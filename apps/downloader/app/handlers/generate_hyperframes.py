from app.hyperframes.generation import handle_generation
from app.providers.llm import call_llm
from app.storage import storage_from_env


def handle_generate_hyperframes(conn, job, *, storage=None, call=call_llm):
    handle_generation(conn, job, storage or storage_from_env(), call)
