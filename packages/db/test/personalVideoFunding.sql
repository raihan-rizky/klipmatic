-- Run against an isolated migrated test database.
alter table auth.users add column if not exists is_anonymous boolean default false;
do $$
declare
  creator uuid := gen_random_uuid();
  project uuid := gen_random_uuid();
  initial uuid := gen_random_uuid();
  another uuid := gen_random_uuid();
  grant_id uuid := gen_random_uuid();
  attempt uuid := gen_random_uuid();
  completed int;
begin
  insert into auth.users(id,email,is_anonymous) values(creator,'personal-video@example.test',true);
  insert into profiles(user_id) values(creator);
  insert into projects(id,user_id,kind,title) values(project,creator,'hyperframes','Test');
  insert into hyperframe_projects(project_id) values(project);
  insert into hyperframe_revisions(id,project_id,number,input) values(initial,project,1,'{}'),(another,project,2,'{}');
  insert into hyperframe_layer_scenes(revision_id,project_id,document) values(initial,project,'{}'),(another,project,'{}');
  update generation_policy set settings=settings || '{"cap":1,"threshold":1,"burst":120}';
  insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request) values(attempt,project,initial,1,'{"mode":"scene"}');
  update hyperframe_layer_runs set status='failed' where id=attempt;
  attempt := gen_random_uuid();
  insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request) values(attempt,project,initial,2,'{"mode":"scene"}');
  update hyperframe_layer_runs set status='done' where id=attempt;
  begin
    insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request) values(gen_random_uuid(),project,another,1,'{"mode":"scene"}');
    raise exception 'Expected full Luna pool';
  exception when raise_exception then
    if sqlerrm <> 'POOL_FULL' then raise; end if;
  end;
  insert into video_key_actions(id,owner_id,provider,endpoint,model,expires_at)
    values(grant_id,creator,'openai_compat','https://example.test/v1','Chosen',now()+interval '30 minutes');
  perform set_config('klipmatic.video_key',grant_id::text,true);
  attempt := gen_random_uuid();
  insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request) values(attempt,project,another,1,'{"mode":"scene"}');
  if not exists(select 1 from hyperframe_layer_runs where id=attempt and request#>>'{personalVideo,model}'='Chosen') then
    raise exception 'Worker did not receive the confirmed model';
  end if;
  update hyperframe_layer_runs set status='done' where id=attempt;
  select count(*) into completed from generation_usage where owner_id=creator and is_video and not personal and status='done';
  if completed<>1 or not exists(select 1 from generation_usage where run_id=attempt and personal and status='done') then
    raise exception 'Incorrect video funding totals';
  end if;
end $$;
