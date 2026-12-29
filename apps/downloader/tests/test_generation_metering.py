import pytest
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import metering
from app.queue import claim_job


@pytest.mark.parametrize("operator", [False, True])
def test_each_edit_attempt_is_metered_and_only_public_work_is_capped(conn, monkeypatch, operator):
    user, = conn.execute("insert into auth.users(email) values ('meter@example.test') returning id").fetchone()
    conn.execute("insert into profiles(user_id) values(%s)", (user,))
    project, = conn.execute("insert into projects(user_id,kind,title) values(%s,'hyperframes','Test') returning id", (user,)).fetchone()
    conn.execute("insert into hyperframe_projects(project_id) values(%s)", (project,))
    revision, = conn.execute("insert into hyperframe_revisions(project_id,number,input) values(%s,1,'{}') returning id", (project,)).fetchone()
    conn.execute("insert into hyperframe_layer_scenes(project_id,revision_id,document) values(%s,%s,'{}')", (project, revision))
    conn.execute("""insert into generation_usage(run_id,origin,owner_id,period,is_video,status,version,token_limit)
        values(gen_random_uuid(),%s,%s,generation_period(),true,'done',1,1000000)""", (revision, user))
    conn.execute("""update generation_policy set settings=jsonb_set(settings,'{registered,tokens}','5000')""")
    if operator:
        conn.execute("""update generation_policy set settings=settings ||
            '{"generationTimeoutMinutes":36,"providerIdleTimeoutMinutes":8,"providerResponseTimeoutMinutes":24}'::jsonb""")
        conn.execute("select set_config('klipmatic.operator',%s,true)", (str(user),))
    run, = conn.execute("""insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request)
        values(gen_random_uuid(),%s,%s,1,'{"mode":"change","prompt":"change"}') returning id""", (project, revision)).fetchone()
    conn.execute("""insert into jobs(type,user_id,project_id,payload) values('hyperframes_layers',%s,%s,%s)""",
                 (user, project, Jsonb({"run_id": str(run), "revision_id": str(revision)})))
    conn.commit()
    job = claim_job(conn, "meter", ("hyperframes_layers",))
    assert job.timeout_seconds == (36 if operator else 30) * 60
    conn.execute("update hyperframe_layer_runs set status='running' where id=%s", (run,))
    conn.commit()
    outputs = []

    def response(provider, prompt, *, output_limit, on_usage, idle_seconds, response_seconds, **options):
        assert (idle_seconds, response_seconds) == ((480, 1440) if operator else (600, 1200))
        outputs.append(output_limit)
        if len(outputs) == 1 or operator:
            on_usage(250)
            return [{"type": "done"}]
        else:
            raise JobError("LAYER_PROVIDER_FAILED", terminal=True)

    monkeypatch.setattr(metering, "provider_records", response)
    assert list(metering.metered_records(conn, job, None, "first")) == [{"type": "done"}]
    if operator:
        assert list(metering.metered_records(conn, job, None, "x" * 6000)) == [{"type": "done"}]
        assert outputs == [16384, 16384]
        assert conn.execute("select sum(tokens) from generation_calls where not estimated").fetchone() == (500,)
        return
    with pytest.raises(JobError) as refusal:
        list(metering.metered_records(conn, job, None, "retry"))
    assert refusal.value.code == "LAYER_PROVIDER_FAILED"
    with pytest.raises(JobError) as exhausted:
        list(metering.metered_records(conn, job, None, "third"))
    assert exhausted.value.code == "TOKEN_LIMIT"
    assert outputs == [4739, 4489]
    assert conn.execute("select tokens, estimated, refused from generation_calls order by tokens").fetchall() == [
        (250, False, False), (4750, True, True),
    ]


def test_slider_budgets_keep_the_legacy_and_operator_limits(conn):
    assert conn.execute("select worker_generation_quality_seconds(null)").fetchone() == (None,)
    for quality, expected in [("low", 300), ("medium", 900), ("high", 1800), ("max", 4500)]:
        assert conn.execute("select worker_generation_quality_seconds(%s)", (quality,)).fetchone() == (expected,)
    assert conn.execute("select worker_deadline_seconds('hyperframes_layers')").fetchone() == (1800,)
    conn.execute("update generation_policy set settings=settings || '{\"generationTimeoutMinutes\":40}'::jsonb")
    assert conn.execute("select worker_generation_quality_seconds('max')").fetchone() == (2400,)
