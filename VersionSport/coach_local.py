"""Optional, in-process Chinese chat for installations without a cloud subscription."""

import logging
import os
from pathlib import Path
from threading import Lock
from time import monotonic

logger = logging.getLogger(__name__)
DEFAULT_MODEL = "qwen2.5-1.5b-instruct-q4_k_m.gguf"
_lock = Lock()
_model = None
_load_retry_at = 0.0


def model_file():
    explicit = os.environ.get("COACH_LOCAL_MODEL")
    if explicit is not None:
        return Path(explicit).expanduser() if explicit.strip() else None
    if os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "VersionSport" / "coach-model" / DEFAULT_MODEL
    return None


def complete(question, history, reference):
    """Return None when busy or unavailable, so chat can answer from the guide."""
    global _model, _load_retry_at
    path = model_file()
    if not path or monotonic() < _load_retry_at or not _lock.acquire(blocking=False):
        return None
    try:
        if _model is None:
            if not path.is_file():
                return None
            from llama_cpp import Llama
            _model = Llama(
                model_path=str(path), chat_format="chatml", n_ctx=3072,
                n_threads=min(6, os.cpu_count() or 2), n_batch=256, verbose=False,
            )
        # Strip chat template delimiters from free text, and cap the context.
        def clean(text):
            return text.replace("<|", "").replace("|>", "")

        instruction = (
            "你是中文运动教练。始终用简体中文回答，直接回答用户最新的问题，结合上文理解追问。"
            "用两三句自然、具体、容易照做的话，不超过120字，不要重复问题或输出英文。"
            "只推荐安全易控制的动作，不建议用家具或易碎品充当负重器械。"
            "不编造用户的身体情况、成绩和饮食数据，不做医疗诊断。信息不足时先追问。"
        )
        if reference:
            instruction += "\n相关动作资料，仅在适用时参考：\n" + reference[:370]
        messages = [{"role": "system", "content": instruction}]
        for item in history[-4:]:
            messages.append({"role": item["role"], "content": clean(item["content"][:160])})
        messages.append({"role": "user", "content": clean(question[:300])})
        started = monotonic()
        stream = _model.create_chat_completion(
            messages=messages, temperature=0.15, max_tokens=210, repeat_penalty=1.12, stream=True,
        )
        parts = []
        for chunk in stream:
            if monotonic() - started > 16:
                return None
            choice = chunk["choices"][0]
            parts.append(choice["delta"].get("content") or "")
            if choice.get("finish_reason") == "stop":
                return "".join(parts)
            if choice.get("finish_reason") == "length":
                text = "".join(parts)
                end = text.rfind("。")
                if end > 20:
                    return text[:end + 1]
        return None
    except Exception as exc:
        # Keep this optional module from taking down the rest of the fitness API.
        logger.warning("本地教练模型暂不可用 (%s)", type(exc).__name__)
        if _model is None:
            _load_retry_at = monotonic() + 60
        return None
    finally:
        _lock.release()
