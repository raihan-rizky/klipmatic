from __future__ import annotations

import base64
import hashlib
import io

from PIL import Image
import psycopg

from app.errors import JobError
from app.queue import Job
from app.storage import Storage
from app.hyperframes.lease import assert_lease


def tracked_write(conn: psycopg.Connection, job: Job, storage: Storage, key: str, data: bytes, mime: str, *, retained: bool = False):
    assert_lease(conn, job)
    conn.execute("insert into hyperframe_artifact_gc (object_key, project_id, delete_after) values (%s, %s, case when %s then null else now() + interval '24 hours' end) on conflict (object_key) do nothing", (key, job.project_id, retained))
    conn.commit()
    storage.put_bytes(key, data, mime)
    if hashlib.sha256(storage.get_bytes(key)).digest() != hashlib.sha256(data).digest():
        raise JobError("STORAGE_FAILED", "A saved object failed its checksum check.", terminal=False)


def prepare_inputs(conn: psycopg.Connection, job: Job, storage: Storage, revision_id: str, *, asset_ids: set[str] | None = None) -> list[dict]:
    assert_lease(conn, job)
    query = "select id, asset_id, path, mime_type, snapshot_key, sha256 from hyperframe_revision_inputs where revision_id = %s and project_id = %s"
    params = [revision_id, job.project_id]
    if asset_ids is not None:
        query += " and asset_id::text = any(%s)"
        params.append(sorted(asset_ids))
    rows = conn.execute(query + " order by path", params).fetchall()
    conn.commit()
    assets = []
    for input_id, asset_id, path, mime, snapshot_key, expected_hash in rows:
        if snapshot_key:
            data = storage.get_bytes(snapshot_key)
            if hashlib.sha256(data).hexdigest() != expected_hash:
                raise JobError("INPUT_MISSING", "A saved input could not be verified.", terminal=True)
        else:
            assert_lease(conn, job)
            original = conn.execute("""select a.storage_key, a.bytes from media_assets a
                join hyperframe_revision_inputs i on i.asset_id = a.id
                where i.id = %s and a.project_id = %s and a.user_id = %s
                  and a.source = 'upload' and a.media_type = 'image' and a.status = 'ready'
                  and i.hold_until > now() and a.mime_type = %s
                for update of a""", (input_id, job.project_id, job.user_id, mime)).fetchone()
            if not original or original[1] > 10 * 1024 * 1024:
                conn.rollback()
                raise JobError("INPUT_MISSING", "An image expired or is no longer available. Choose it again before retrying.", terminal=True)
            data = storage.get_bytes(original[0])
            if len(data) != original[1]:
                conn.rollback()
                raise JobError("INPUT_MISSING", "An image changed during preparation.", terminal=True)
            digest = hashlib.sha256(data).hexdigest()
            snapshot_key = f"hyperframes/{job.user_id}/{job.project_id}/{revision_id}/inputs/{digest}/{path.split('/')[-1]}"
            conn.commit()
            tracked_write(conn, job, storage, snapshot_key, data, mime, retained=True)
            assert_lease(conn, job)
            conn.execute("update hyperframe_revision_inputs set snapshot_key = %s, sha256 = %s, bytes = %s, hold_until = null where id = %s", (snapshot_key, digest, len(data), input_id))
            conn.commit()
        if not data or len(data) > 10 * 1024 * 1024:
            raise JobError("INPUT_INVALID", "An input image exceeds its size limit.", terminal=True)
        try:
            with Image.open(io.BytesIO(data)) as image:
                width, height = image.size
                if width > 8192 or height > 8192 or width * height > 32_000_000 or Image.MIME.get(image.format) != mime:
                    raise ValueError("Invalid dimensions or image format")
                image.verify()
        except Exception:
            raise JobError("INPUT_INVALID", "An input image could not be decoded within the image limits.", terminal=True) from None
        assets.append({"path": path, "mimeType": mime, "sha256": hashlib.sha256(data).hexdigest(), "base64": base64.b64encode(data).decode("ascii")})
    return assets
