"""GeoWorkspaceStudio Pure-CPU Micro-Model Engine (v1.0).

Zero external ML dependencies (pure Python + NumPy, runs out-of-the-box inside
release/runtime/python/python.exe on low-spec CPU-only Windows machines).

Provides:
1. Hardware Capability Probe (CPU/RAM/GPU detection for local vs external training routing).
2. Model 1 - LogTriageMicroModel: Char+Word TF-IDF + L2-Regularized Softmax + Golden KB
   Cosine Matcher + Base/Local Overlay (personal developer overrides without Git conflicts).
3. Model 2 - McpSelectorRanker: Pure-NumPy fuzzy DOM control & historical selector ranker
   trained from mcp_accel/selector_hints.json to reduce gis_dialog_action friction.
4. Open-Source Dataset Hygiene & Conflict Detector (privacy leak scan + same-text label conflict check).
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import math
import os
import platform
import random
import re
import subprocess
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np

TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+|[\u4e00-\u9fff]")

_RE_WIN_PATH = re.compile(r"[A-Za-z]:\\(?:[^\\/:*?\"<>|\r\n'\"]+\\)*[^\\/:*?\"<>|\r\n'\"]*")
_RE_IPV4 = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b")
_RE_TS_HOST = re.compile(r"\b[a-zA-Z0-9-]+\.tail[a-zA-Z0-9]+\.ts\.net(?::\d+)?\b")
_RE_BEARER = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._\-]{8,}")
_RE_SECRET = re.compile(
    r'(?i)(["\']?(?:password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie)["\']?\s*[:=]\s*)'
    r'(?:"[^"]*"|\'[^\']*\'|[^\s,;}]+)'
)
_RE_HEX_ID = re.compile(r"\b[0-9a-fA-F]{16,}\b")
_RE_NUM_SEC = re.compile(r"\b\d+\.\d+\s*秒")
_RE_LARGE_NUM = re.compile(r"\b\d{1,3}(?:,\d{3})+\b")

CLASS_DESC_ZH: dict[str, str] = {
    "restart_noise": "重启/会话残留噪声",
    "code_regression": "代码回归/接口崩溃",
    "heartbeat_stall": "主线程心跳停滞/渲染假死",
    "data_and_gis_error": "空间数据/GDAL/图层异常",
    "mcp_protocol_error": "MCP 协议/鉴权/治理异常",
    "runtime_warning": "一般运行时告警",
}


def sanitize_log_text(text: str, limit: int = 260) -> str:
    """Scrub local paths, LAN IPs, Tailscale hosts, secrets, and hex IDs."""
    if not text:
        return ""
    s = str(text).replace("\r", " ").replace("\n", " ")
    s = _RE_TS_HOST.sub("<TS_HOST>", s)
    s = _RE_BEARER.sub(r"\1<TOKEN>", s)
    s = _RE_SECRET.sub(r"\1[REDACTED]", s)
    s = _RE_WIN_PATH.sub("<WIN_PATH>", s)
    s = _RE_IPV4.sub("<IP>", s)
    s = _RE_HEX_ID.sub("<HEX_ID>", s)
    s = _RE_NUM_SEC.sub("<N> 秒", s)
    s = _RE_LARGE_NUM.sub("<NUM>", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit]


def has_privacy_leak(text: str) -> bool:
    """Return True if text still contains unsanitized local paths, LAN IPs, Tailscale hosts, or tokens."""
    s = str(text or "")
    if not s:
        return False
    return bool(
        _RE_WIN_PATH.search(s)
        or _RE_IPV4.search(s)
        or _RE_TS_HOST.search(s)
        or _RE_BEARER.search(s)
        or _RE_SECRET.search(s)
    )


def probe_hardware() -> dict[str, Any]:
    """Detect local CPU, RAM, and NVIDIA GPU capability for training/inference routing."""
    cpu_cores = os.cpu_count() or 2
    ram_gb = 0.0
    try:
        if platform.system() == "Windows":
            class _MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = _MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            ram_gb = round(stat.ullTotalPhys / (1024 ** 3), 1)
    except Exception:
        pass

    gpu_name = ""
    vram_gb = 0.0
    try:
        r = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2,
        )
        if r.returncode == 0 and r.stdout.strip():
            parts = r.stdout.strip().splitlines()[0].split(",")
            gpu_name = parts[0].strip()
            vram_gb = round(float(parts[1].strip()) / 1024.0, 1)
    except Exception:
        pass

    can_cpu = (ram_gb >= 4.0) or (ram_gb == 0.0)
    can_gpu = vram_gb >= 6.0
    return {
        "cpuCores": cpu_cores,
        "ramGb": ram_gb,
        "gpuName": gpu_name or "CPU Only",
        "vramGb": vram_gb,
        "canTrainCpuLight": can_cpu,
        "canTrainVisionFull": can_gpu,
        "recommendedMode": "full_local" if can_gpu else "cpu_light_only",
    }


def extract_features(text: str) -> list[str]:
    """Mixed English word + Chinese char unigram/bigram tokenizer (zero external deps)."""
    s = (text or "").lower()
    raw = TOKEN_RE.findall(s)
    feats = list(raw)
    zh_chars = [t for t in raw if "\u4e00" <= t <= "\u9fff"]
    for i in range(len(zh_chars) - 1):
        feats.append(zh_chars[i] + zh_chars[i + 1])
    for i in range(len(raw) - 1):
        if len(raw[i]) > 1 and len(raw[i + 1]) > 1:
            feats.append(raw[i] + "_" + raw[i + 1])
    return feats


def _bootstrap_log_label(level: str, component: str, code: str, message: str) -> str:
    """Objective weak-supervision labeler for initial v1.0 bootstrap."""
    comp = (component or "").lower()
    cd = (code or "").upper()
    msg = message or ""
    low = msg.lower()

    if cd in ("HEARTBEAT_STALLED", "HEARTBEAT_RECOVERED", "WEBVIEW_PROCESS_FAILED", "SHUTDOWN_TIMEOUT") or \
       any(k in msg for k in ("事件循环无响应", "主线程心跳恢复", "关闭守卫等待前端响应超时", "心跳停滞")) or \
       "renderprocessunresponsive" in low:
        return "heartbeat_stall"

    if any(k in msg for k in (
        "数据源未注册或不属于当前会话",
        "无效的请求验证令牌",
        "请先登录",
        "未登录",
    )) or (cd == "JS_REJECTION" and "failed to fetch" in low):
        return "restart_noise"

    if any(k in msg for k in (
        "Streamable HTTP MCP",
        "MCP Token",
        "MCP Bearer",
        "请求来源不受信任",
        "裁决结论仅支持",
    )) or "mcp" in cd.lower():
        return "mcp_protocol_error"

    if cd in ("REQUEST_HANDLER_CRASH", "JS_ERROR", "UNCAUGHT_ERROR") or \
       any(k in msg for k in (
           "AttributeError:", "NameError:", "ReferenceError:",
           "ModuleNotFoundError:", "UnboundLocalError:", "TypeError:",
           "KeyError:", "ValueError:", "SyntaxError:", "ImportError:",
           "Traceback", "接口不存在", "is not defined", "has no attribute",
           "Attempting to run(), but is already running",
       )):
        return "code_regression"

    if any(k in msg for k in (
        "openfilegdb", "ERROR 1:", "空间索引包含", "修整要素",
        "仅允许读取项目 workspace", "必须使用本机绝对路径",
        "此来源正在保存", "异常属性字节", "已授权的图层来源",
        "GDAL", "OGR", "图层", "几何", "坐标系", "矢量",
    )) or comp == "python.gdal":
        return "data_and_gis_error"

    return "runtime_warning"


def format_log_feature_text(level: str, component: str, code: str, san_msg: str, det_keys: list[str] | None = None) -> str:
    keys_str = ",".join(det_keys[:6]) if det_keys else ""
    return f"LVL:{level.upper()} COMP:{component} CODE:{code} KEYS:{keys_str} MSG:{san_msg}"


def check_dataset_hygiene(jsonl_paths: list[Path | str]) -> dict[str, Any]:
    """Open-source PR gate: detect privacy leaks and same-text label conflicts across JSONL slices."""
    leak_rows: list[dict[str, Any]] = []
    seen_labels: dict[str, set[str]] = defaultdict(set)
    total_rows = 0
    for fp in jsonl_paths:
        p = Path(fp)
        if not p.exists():
            continue
        with p.open("r", encoding="utf-8", errors="ignore") as fh:
            for idx, ln in enumerate(fh, 1):
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    rec = json.loads(ln)
                except Exception:
                    continue
                total_rows += 1
                txt = str(rec.get("text") or rec.get("message") or "")
                lbl = str(rec.get("label") or "")
                if _RE_WIN_PATH.search(txt) or _RE_TS_HOST.search(txt) or _RE_IPV4.search(txt) or _RE_BEARER.search(txt):
                    leak_rows.append({"file": p.name, "line": idx, "snippet": txt[:80]})
                if txt and lbl:
                    seen_labels[txt].add(lbl)

    conflicts = [
        {"text": t[:100], "labels": sorted(lbls)}
        for t, lbls in seen_labels.items()
        if len(lbls) > 1
    ]
    return {
        "ok": (len(leak_rows) == 0) and (len(conflicts) == 0),
        "totalRows": total_rows,
        "privacyLeaks": len(leak_rows),
        "leakSamples": leak_rows[:10],
        "labelConflicts": len(conflicts),
        "conflictSamples": conflicts[:10],
    }


class LogTriageMicroModel:
    def __init__(self) -> None:
        self.vocab: dict[str, int] = {}
        self.idf: np.ndarray | None = None
        self.classes: list[str] = []
        self.W: np.ndarray | None = None
        self.b: np.ndarray | None = None
        self.meta: dict[str, Any] = {}
        self.kb_items: list[dict[str, Any]] = []
        self.kb_vecs: np.ndarray | None = None
        self.local_overlay: dict[str, str] = {}

    @property
    def ready(self) -> bool:
        return self.W is not None and self.b is not None and self.idf is not None and bool(self.vocab)

    def _vectorize(self, docs: list[list[str]]) -> np.ndarray:
        n = len(docs)
        v = len(self.vocab)
        x = np.zeros((n, v), dtype=np.float32)
        for i, feats in enumerate(docs):
            cnt = Counter(feats)
            for f, c in cnt.items():
                idx = self.vocab.get(f)
                if idx is not None:
                    x[i, idx] = (1.0 + math.log(c)) * self.idf[idx]
            norm = float(np.linalg.norm(x[i]))
            if norm > 0.0:
                x[i] /= norm
        return x

    def fit(self, rows: list[dict[str, Any]], max_vocab: int = 3500, epochs: int = 160, lr: float = 0.08, reg: float = 1e-4) -> dict[str, Any]:
        t0 = time.perf_counter()
        docs = [extract_features(r["text"]) for r in rows]
        labels = [r["label"] for r in rows]
        self.classes = sorted(set(labels))
        c2i = {c: i for i, c in enumerate(self.classes)}
        y = np.array([c2i[l] for l in labels], dtype=np.int32)

        df: Counter[str] = Counter()
        for d in docs:
            for f in set(d):
                df[f] += 1
        top_feats = [f for f, _ in df.most_common(max_vocab)]
        self.vocab = {f: i for i, f in enumerate(top_feats)}
        v, n, c = len(self.vocab), len(docs), len(self.classes)

        self.idf = np.zeros(v, dtype=np.float32)
        for f, idx in self.vocab.items():
            self.idf[idx] = math.log((1.0 + n) / (1.0 + df[f])) + 1.0

        x = self._vectorize(docs)
        class_counts = np.bincount(y, minlength=c).astype(np.float32)
        class_w = n / (c * np.maximum(class_counts, 1.0))
        sample_w = class_w[y]
        sample_w = sample_w / sample_w.mean()

        w = np.zeros((v, c), dtype=np.float32)
        b = np.zeros((c,), dtype=np.float32)
        mw, vw = np.zeros_like(w), np.zeros_like(w)
        mb, vb = np.zeros_like(b), np.zeros_like(b)
        b1, b2, eps = 0.9, 0.999, 1e-8

        y_oh = np.zeros((n, c), dtype=np.float32)
        y_oh[np.arange(n), y] = 1.0

        for ep in range(1, epochs + 1):
            logits = x @ w + b
            logits -= logits.max(axis=1, keepdims=True)
            exp_l = np.exp(logits)
            probs = exp_l / exp_l.sum(axis=1, keepdims=True)

            diff = (probs - y_oh) * sample_w[:, None] / n
            gw = x.T @ diff + reg * w
            gb = diff.sum(axis=0)

            mw = b1 * mw + (1.0 - b1) * gw
            vw = b2 * vw + (1.0 - b2) * (gw * gw)
            mb = b1 * mb + (1.0 - b1) * gb
            vb = b2 * vb + (1.0 - b2) * (gb * gb)

            w -= lr * (mw / (1.0 - b1 ** ep)) / (np.sqrt(vw / (1.0 - b2 ** ep)) + eps)
            b -= lr * (mb / (1.0 - b1 ** ep)) / (np.sqrt(vb / (1.0 - b2 ** ep)) + eps)

        self.W = w
        self.b = b
        return {
            "trainMs": round((time.perf_counter() - t0) * 1000, 1),
            "vocabSize": v,
            "numSamples": n,
            "numClasses": c,
        }

    def load_kb_entries(self, entries: list[dict[str, Any]]) -> None:
        if not self.ready or not entries:
            return
        self.kb_items = []
        kb_docs: list[list[str]] = []
        for e in entries:
            if not isinstance(e, dict):
                continue
            title = sanitize_log_text(str(e.get("title") or ""), limit=120)
            rule = sanitize_log_text(str(e.get("rule") or e.get("summary") or ""), limit=200)
            mod = str(e.get("module") or "")
            self.kb_items.append({"id": str(e.get("id") or ""), "module": mod, "title": title})
            kb_docs.append(extract_features(f"{mod} {title} {rule}"))
        self.kb_vecs = self._vectorize(kb_docs) if kb_docs else None

    def load_local_overlay(self, overlay_path: Path) -> int:
        self.local_overlay = {}
        if not overlay_path.exists():
            return 0
        try:
            for ln in overlay_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                ln = ln.strip()
                if not ln:
                    continue
                rec = json.loads(ln)
                if isinstance(rec, dict) and rec.get("text") and rec.get("label"):
                    self.local_overlay[str(rec["text"])] = str(rec["label"])
        except Exception:
            pass
        return len(self.local_overlay)

    def predict(self, texts: list[str]) -> list[dict[str, Any]]:
        if not self.ready or not texts:
            return []
        docs = [extract_features(t) for t in texts]
        x = self._vectorize(docs)
        logits = x @ self.W + self.b
        logits -= logits.max(axis=1, keepdims=True)
        probs = np.exp(logits)
        probs /= probs.sum(axis=1, keepdims=True)

        out: list[dict[str, Any]] = []
        for i, txt in enumerate(texts):
            if txt in self.local_overlay:
                lbl = self.local_overlay[txt]
                conf = 1.0
                src = "local_overlay"
            else:
                idx = int(np.argmax(probs[i]))
                lbl = self.classes[idx]
                conf = float(probs[i, idx])
                src = "base_model"

            kb_hint = ""
            if self.kb_vecs is not None and lbl != "restart_noise":
                sims = self.kb_vecs @ x[i]
                best = int(np.argmax(sims))
                if float(sims[best]) >= 0.09:
                    kb_hint = self.kb_items[best]["title"]
            out.append({
                "label": lbl,
                "labelZh": CLASS_DESC_ZH.get(lbl, lbl),
                "confidence": round(conf, 4),
                "source": src,
                "kbHint": kb_hint,
            })
        return out

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "log_triage_base.npz"
        meta_path = model_dir / "log_triage_meta.json"
        np.savez_compressed(npz_path, W=self.W, b=self.b, idf=self.idf)
        meta = {
            "version": "1.0.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "classes": self.classes,
            "vocab": self.vocab,
        }
        if extra_meta:
            meta.update(extra_meta)
        self.meta = meta
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        size_kb = round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": size_kb}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "log_triage_base.npz"
        meta_path = model_dir / "log_triage_meta.json"
        if not (npz_path.exists() and meta_path.exists()):
            return False
        try:
            data = np.load(npz_path)
            self.W = data["W"]
            self.b = data["b"]
            self.idf = data["idf"]
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.classes = list(meta.get("classes") or [])
            self.vocab = dict(meta.get("vocab") or {})
            self.meta = meta
            self.load_local_overlay(model_dir / "log_triage_local_overlay.jsonl")
            return self.ready
        except Exception:
            return False


class McpSelectorRanker:
    """Lightweight CPU ranker for fuzzy DOM control & historical MCP selector matching."""

    def __init__(self) -> None:
        self.vocab: dict[str, int] = {}
        self.idf: np.ndarray | None = None
        self.hint_keys: list[str] = []
        self.hint_priors: np.ndarray | None = None
        self.hint_vecs: np.ndarray | None = None
        self.meta: dict[str, Any] = {}

    @property
    def ready(self) -> bool:
        return self.idf is not None and self.hint_vecs is not None and bool(self.hint_keys)

    def _vectorize(self, docs: list[list[str]]) -> np.ndarray:
        n, v = len(docs), len(self.vocab)
        x = np.zeros((n, v), dtype=np.float32)
        for i, feats in enumerate(docs):
            cnt = Counter(feats)
            for f, c in cnt.items():
                idx = self.vocab.get(f)
                if idx is not None:
                    x[i, idx] = (1.0 + math.log(c)) * self.idf[idx]
            norm = float(np.linalg.norm(x[i]))
            if norm > 0.0:
                x[i] /= norm
        return x

    def fit_from_hints(self, hints: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter()
        keys: list[str] = []
        priors: list[float] = []
        docs: list[list[str]] = []
        for k, v in (hints or {}).items():
            if not isinstance(k, str) or not k.strip():
                continue
            hits = float(v.get("hits", 1)) if isinstance(v, dict) else 1.0
            keys.append(k)
            priors.append(math.log1p(max(hits, 0.0)))
            docs.append(extract_features(k.replace(":", " ").replace("#", " ").replace("-", " ")))

        if not keys:
            return {"ok": False, "error": "empty_hints"}

        df: Counter[str] = Counter()
        for d in docs:
            for f in set(d):
                df[f] += 1
        self.vocab = {f: i for i, (f, _) in enumerate(df.most_common(2500))}
        n, vlen = len(docs), len(self.vocab)
        self.idf = np.zeros(vlen, dtype=np.float32)
        for f, idx in self.vocab.items():
            self.idf[idx] = math.log((1.0 + n) / (1.0 + df[f])) + 1.0

        self.hint_keys = keys
        p_arr = np.array(priors, dtype=np.float32)
        max_p = float(p_arr.max()) if p_arr.size else 1.0
        self.hint_priors = p_arr / max(max_p, 1.0)
        self.hint_vecs = self._vectorize(docs)
        return {
            "ok": True,
            "trainMs": round((time.perf_counter() - t0) * 1000, 1),
            "hintCount": n,
            "vocabSize": vlen,
        }

    def rank_known_hints(self, query: str, top_k: int = 5) -> list[dict[str, Any]]:
        if not self.ready or not query:
            return []
        q_vec = self._vectorize([extract_features(query.replace(":", " ").replace("#", " ").replace("-", " "))])[0]
        sims = self.hint_vecs @ q_vec
        scores = 0.85 * sims + 0.15 * self.hint_priors
        order = np.argsort(-scores)[:max(1, top_k)]
        out: list[dict[str, Any]] = []
        for idx in order:
            if float(sims[idx]) <= 0.0:
                continue
            out.append({"hint": self.hint_keys[idx], "score": round(float(scores[idx]), 4), "sim": round(float(sims[idx]), 4)})
        return out

    def rank_candidates(self, query: str, candidates: list[dict[str, Any]], top_k: int = 3) -> list[dict[str, Any]]:
        """Rank visible DOM controls against a fuzzy target query/selector in <2ms on CPU."""
        if not query or not candidates:
            return []
        q_feats = set(extract_features(query.replace("#", " ").replace("-", " ").replace("_", " ")))
        scored: list[tuple[float, dict[str, Any]]] = []
        for cand in candidates:
            if not isinstance(cand, dict):
                continue
            desc = " ".join(str(cand.get(k) or "") for k in ("text", "selector", "ariaLabel", "title", "id"))
            c_feats = set(extract_features(desc.replace("#", " ").replace("-", " ").replace("_", " ")))
            overlap = len(q_feats & c_feats)
            denom = math.sqrt(max(len(q_feats) * len(c_feats), 1))
            sim = overlap / denom
            if self.ready:
                sel = str(cand.get("selector") or cand.get("text") or "")
                if sel and any(sel in hk for hk in self.hint_keys):
                    sim += 0.12
            if sim > 0.0:
                scored.append((sim, cand))
        scored.sort(key=lambda x: x[0], reverse=True)
        return [{"score": round(s, 4), **c} for s, c in scored[:max(1, top_k)]]

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "mcp_selector_base.npz"
        meta_path = model_dir / "mcp_selector_meta.json"
        np.savez_compressed(npz_path, idf=self.idf, hint_priors=self.hint_priors, hint_vecs=self.hint_vecs)
        meta = {
            "version": "1.0.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "hintCount": len(self.hint_keys),
            "hintKeys": self.hint_keys,
            "vocab": self.vocab,
        }
        if extra_meta:
            meta.update(extra_meta)
        self.meta = meta
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        size_kb = round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": size_kb}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "mcp_selector_base.npz"
        meta_path = model_dir / "mcp_selector_meta.json"
        if not (npz_path.exists() and meta_path.exists()):
            return False
        try:
            data = np.load(npz_path)
            self.idf = data["idf"]
            self.hint_priors = data["hint_priors"]
            self.hint_vecs = data["hint_vecs"]
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.hint_keys = list(meta.get("hintKeys") or [])
            self.vocab = dict(meta.get("vocab") or {})
            self.meta = meta
            return self.ready
        except Exception:
            return False


_CACHED_LOG_MODEL: tuple[float, LogTriageMicroModel] | None = None
_CACHED_SEL_MODEL: tuple[float, McpSelectorRanker] | None = None


def add_local_overlay_correction(model_dir: Path, text: str, label: str, note: str = "") -> dict[str, Any]:
    """Append a developer personal override without touching public Git datasets."""
    if label not in CLASS_DESC_ZH:
        return {"ok": False, "error": f"不支持的类别：{label}"}
    model_dir.mkdir(parents=True, exist_ok=True)
    fp = model_dir / "log_triage_local_overlay.jsonl"
    rec = {
        "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
        "text": sanitize_log_text(text, limit=300),
        "label": label,
        "note": sanitize_log_text(note, limit=120),
    }
    with fp.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    global _CACHED_LOG_MODEL
    _CACHED_LOG_MODEL = None
    return {"ok": True, "path": str(fp), "record": rec}


def get_disabled_slots(model_dir: Path) -> set[str]:
    fp = model_dir / "disabled_slots.json"
    if not fp.exists():
        return set()
    try:
        d = json.loads(fp.read_text(encoding="utf-8"))
        if isinstance(d, list):
            return {str(x).strip() for x in d if str(x).strip()}
    except Exception:
        pass
    return set()


def is_slot_disabled(model_dir: Path, slot_id: str) -> bool:
    return str(slot_id or "").strip() in get_disabled_slots(model_dir)


def clear_model_caches() -> None:
    global _CACHED_LOG_MODEL, _CACHED_SEL_MODEL, _CACHED_KB_MODEL
    global _CACHED_RECIPE_MODEL, _CACHED_IMPACT_MODEL, _CACHED_UI_ANOMALY_MODEL
    _CACHED_LOG_MODEL = None
    _CACHED_SEL_MODEL = None
    _CACHED_KB_MODEL = None
    _CACHED_RECIPE_MODEL = None
    _CACHED_IMPACT_MODEL = None
    _CACHED_UI_ANOMALY_MODEL = None


def set_slot_enabled(model_dir: Path, slot_id: str, enabled: bool) -> dict[str, Any]:
    sid = str(slot_id or "").strip()
    valid_ids = {s["id"] for s in list_registered_model_specs()}
    mf_fp = model_dir / "manifest.json"
    if mf_fp.is_file():
        try:
            mf = json.loads(mf_fp.read_text(encoding="utf-8"))
            valid_ids.update((mf.get("slots") or {}).keys())
        except Exception:
            pass
    if sid not in valid_ids:
        return {"ok": False, "error": f"未知模型槽位：{sid}"}
    model_dir.mkdir(parents=True, exist_ok=True)
    dis = get_disabled_slots(model_dir)
    if enabled:
        dis.discard(sid)
    else:
        dis.add(sid)
    fp = model_dir / "disabled_slots.json"
    fp.write_text(json.dumps(sorted(dis), ensure_ascii=False, indent=2), encoding="utf-8")
    clear_model_caches()
    return {"ok": True, "slot": sid, "enabled": bool(enabled), "disabledSlots": sorted(dis)}


def get_log_triage_model(model_dir: Path, kb_entries: list[dict[str, Any]] | None = None) -> LogTriageMicroModel | None:
    global _CACHED_LOG_MODEL
    if is_slot_disabled(model_dir, "log_triage"):
        return None
    npz_path = model_dir / "log_triage_base.npz"
    if not npz_path.exists():
        return None
    ov_path = model_dir / "log_triage_local_overlay.jsonl"
    mtime = npz_path.stat().st_mtime + (ov_path.stat().st_mtime if ov_path.exists() else 0.0)
    if _CACHED_LOG_MODEL is not None and _CACHED_LOG_MODEL[0] == mtime:
        return _CACHED_LOG_MODEL[1]
    m = LogTriageMicroModel()
    if not m.load(model_dir):
        return None
    if kb_entries:
        m.load_kb_entries(kb_entries)
    _CACHED_LOG_MODEL = (mtime, m)
    return m


def get_mcp_selector_ranker(model_dir: Path) -> McpSelectorRanker | None:
    global _CACHED_SEL_MODEL
    if is_slot_disabled(model_dir, "mcp_selector"):
        return None
    npz_path = model_dir / "mcp_selector_base.npz"
    if not npz_path.exists():
        return None
    mtime = npz_path.stat().st_mtime
    if _CACHED_SEL_MODEL is not None and _CACHED_SEL_MODEL[0] == mtime:
        return _CACHED_SEL_MODEL[1]
    m = McpSelectorRanker()
    if not m.load(model_dir):
        return None
    _CACHED_SEL_MODEL = (mtime, m)
    return m


def train_log_triage_from_logs(
    log_dir: Path,
    model_dir: Path,
    dataset_dir: Path | None = None,
    kb_entries: list[dict[str, Any]] | None = None,
    min_eval_acc: float = 0.80,
    seed: int = 42,
) -> dict[str, Any]:
    """Extract sanitized dataset from release/logs/*.jsonl, train pure-NumPy model, verify Eval Set gate."""
    log_files = sorted(Path(log_dir).glob("*.jsonl"))
    if not log_files:
        return {"ok": False, "error": f"日志目录无 .jsonl 文件：{log_dir}"}

    buckets: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    total_abnormal = 0
    for lf in log_files:
        day = lf.stem
        with lf.open("r", encoding="utf-8", errors="ignore") as fh:
            for ln in fh:
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    rec = json.loads(ln)
                except Exception:
                    continue
                if not isinstance(rec, dict):
                    continue
                lvl = str(rec.get("level") or "").upper()
                if lvl not in ("WARNING", "ERROR", "CRITICAL", "FATAL"):
                    continue
                total_abnormal += 1
                comp = str(rec.get("component") or rec.get("source") or "unknown")
                code = str(rec.get("code") or rec.get("event") or "")
                raw_msg = str(rec.get("message") or rec.get("msg") or "")
                san_msg = sanitize_log_text(raw_msg)
                det = rec.get("details")
                det_keys = sorted(det.keys())[:6] if isinstance(det, dict) else []
                lbl = _bootstrap_log_label(lvl, comp, code, raw_msg)
                sig = hashlib.sha1(f"{lvl}|{comp}|{code}|{san_msg}".encode("utf-8")).hexdigest()[:12]
                buckets[(lbl, sig)].append({
                    "id": f"{day}_{sig}",
                    "day": day,
                    "level": lvl,
                    "component": comp,
                    "code": code,
                    "message": san_msg,
                    "text": format_log_feature_text(lvl, comp, code, san_msg, det_keys),
                    "label": lbl,
                })

    if total_abnormal < 10:
        return {"ok": False, "error": f"异常样本过少（{total_abnormal} 条），暂不训练"}

    rng = random.Random(seed)
    by_class: dict[str, list[tuple[str, list[dict[str, Any]]]]] = defaultdict(list)
    for (lbl, sig), items in buckets.items():
        by_class[lbl].append((sig, items))

    eval_rows: list[dict[str, Any]] = []
    train_rows: list[dict[str, Any]] = []
    target_eval = {
        "restart_noise": 8,
        "code_regression": 12,
        "heartbeat_stall": 8,
        "data_and_gis_error": 10,
        "mcp_protocol_error": 6,
        "runtime_warning": 6,
    }
    for lbl, sig_list in sorted(by_class.items()):
        rng.shuffle(sig_list)
        n_eval = min(target_eval.get(lbl, 6), max(1, len(sig_list) // 3)) if len(sig_list) >= 3 else 0
        for _, items in sig_list[:n_eval]:
            eval_rows.append(items[0])
        for _, items in sig_list[n_eval:]:
            k = min(len(items), max(1, min(4, int(len(items) ** 0.35))))
            chosen = rng.sample(items, k) if len(items) > k else items
            train_rows.extend(chosen)

    if dataset_dir is not None:
        dataset_dir.mkdir(parents=True, exist_ok=True)
        train_fp = dataset_dir / "log_triage_base_01.jsonl"
        eval_fp = dataset_dir / "log_triage_eval.jsonl"
        train_fp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in train_rows) + "\n", encoding="utf-8")
        eval_fp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in eval_rows) + "\n", encoding="utf-8")
        hygiene = check_dataset_hygiene([train_fp, eval_fp])
        if not hygiene["ok"]:
            return {"ok": False, "error": "数据集脱敏或冲突门禁未通过", "hygiene": hygiene}
    else:
        hygiene = {"ok": True, "privacyLeaks": 0, "labelConflicts": 0}

    model = LogTriageMicroModel()
    fit_stats = model.fit(train_rows)
    if kb_entries:
        model.load_kb_entries(kb_entries)

    eval_acc = 1.0
    per_class: dict[str, str] = {}
    if eval_rows:
        preds = model.predict([r["text"] for r in eval_rows])
        correct = 0
        pc: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        for r, p in zip(eval_rows, preds):
            gt = r["label"]
            pc[gt][1] += 1
            if p["label"] == gt:
                correct += 1
                pc[gt][0] += 1
        eval_acc = round(correct / len(eval_rows), 4)
        per_class = {k: f"{v[0]}/{v[1]}" for k, v in sorted(pc.items())}

    if eval_rows and eval_acc < min_eval_acc:
        return {
            "ok": False,
            "error": f"黄金考卷准确率 {eval_acc} 低于门禁阈值 {min_eval_acc}，已阻止覆盖线上权重",
            "evalAccuracy": eval_acc,
            "perClass": per_class,
        }

    saved = model.save(model_dir, extra_meta={
        "evalAccuracy": eval_acc,
        "evalCount": len(eval_rows),
        "trainSamples": len(train_rows),
        "sourceAbnormalLines": total_abnormal,
    })
    global _CACHED_LOG_MODEL
    _CACHED_LOG_MODEL = None
    return {
        "ok": True,
        "model": "log_triage",
        "fit": fit_stats,
        "evalAccuracy": eval_acc,
        "evalCount": len(eval_rows),
        "perClass": per_class,
        "hygiene": hygiene,
        "saved": saved,
    }


def train_mcp_selector_from_hints(hints_path: Path, model_dir: Path) -> dict[str, Any]:
    if not hints_path.exists():
        return {"ok": False, "error": f"未找到 selector_hints.json：{hints_path}"}
    hints = json.loads(hints_path.read_text(encoding="utf-8"))
    ranker = McpSelectorRanker()
    fit_res = ranker.fit_from_hints(hints)
    if not fit_res.get("ok"):
        return fit_res
    saved = ranker.save(model_dir, extra_meta={"trainMs": fit_res["trainMs"]})
    global _CACHED_SEL_MODEL
    _CACHED_SEL_MODEL = None
    return {"ok": True, "model": "mcp_selector", "fit": fit_res, "saved": saved}


class KbRankerMicroModel:
    """Pure-NumPy TF-IDF semantic ranker for KB/Skill recall (MODEL_SLOTS_CONTRACT: kb_ranker)."""

    def __init__(self) -> None:
        self.vocab: dict[str, int] = {}
        self.idf: np.ndarray | None = None
        self.doc_ids: list[str] = []
        self.doc_vecs: np.ndarray | None = None
        self.meta: dict[str, Any] = {}

    @property
    def ready(self) -> bool:
        return self.idf is not None and self.doc_vecs is not None and bool(self.doc_ids)

    def _vectorize(self, docs: list[list[str]]) -> np.ndarray:
        n, v = len(docs), len(self.vocab)
        x = np.zeros((n, v), dtype=np.float32)
        for i, feats in enumerate(docs):
            cnt = Counter(feats)
            for f, c in cnt.items():
                idx = self.vocab.get(f)
                if idx is not None:
                    x[i, idx] = (1.0 + math.log(c)) * self.idf[idx]
            norm = float(np.linalg.norm(x[i]))
            if norm > 0.0:
                x[i] /= norm
        return x

    def fit_from_kb(self, entries: list[dict[str, Any]]) -> dict[str, Any]:
        t0 = time.perf_counter()
        ids: list[str] = []
        docs: list[list[str]] = []
        for e in (entries or []):
            if not isinstance(e, dict):
                continue
            eid = str(e.get("id") or e.get("title") or "").strip()
            if not eid:
                continue
            txt = f"{e.get('module','')} {e.get('kind','')} {e.get('title','')} {e.get('rule', e.get('summary',''))}"
            ids.append(eid)
            docs.append(extract_features(sanitize_log_text(txt, limit=400)))
        if not ids:
            return {"ok": False, "error": "empty_kb"}

        df: Counter[str] = Counter()
        for d in docs:
            for f in set(d):
                df[f] += 1
        self.vocab = {f: i for i, (f, _) in enumerate(df.most_common(3000))}
        n, vlen = len(docs), len(self.vocab)
        self.idf = np.zeros(vlen, dtype=np.float32)
        for f, idx in self.vocab.items():
            self.idf[idx] = math.log((1.0 + n) / (1.0 + df[f])) + 1.0
        self.doc_ids = ids
        self.doc_vecs = self._vectorize(docs)
        return {"ok": True, "trainMs": round((time.perf_counter() - t0) * 1000, 1), "docCount": n, "vocabSize": vlen}

    def rank_ids(self, intent: str, module: str = "", top_k: int = 8) -> list[str]:
        if not self.ready or not (intent or module):
            return []
        q_vec = self._vectorize([extract_features(f"{module} {intent}")])[0]
        sims = self.doc_vecs @ q_vec
        order = np.argsort(-sims)[:max(1, top_k)]
        return [self.doc_ids[i] for i in order if float(sims[i]) >= 0.05]

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "kb_ranker_base.npz"
        meta_path = model_dir / "kb_ranker_meta.json"
        np.savez_compressed(npz_path, idf=self.idf, doc_vecs=self.doc_vecs)
        meta = {
            "version": "1.0.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "docCount": len(self.doc_ids),
            "docIds": self.doc_ids,
            "vocab": self.vocab,
        }
        if extra_meta:
            meta.update(extra_meta)
        self.meta = meta
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        size_kb = round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": size_kb}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "kb_ranker_base.npz"
        meta_path = model_dir / "kb_ranker_meta.json"
        if not (npz_path.exists() and meta_path.exists()):
            return False
        try:
            data = np.load(npz_path)
            self.idf = data["idf"]
            self.doc_vecs = data["doc_vecs"]
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.doc_ids = list(meta.get("docIds") or [])
            self.vocab = dict(meta.get("vocab") or {})
            self.meta = meta
            return self.ready
        except Exception:
            return False


_CACHED_KB_MODEL: tuple[float, KbRankerMicroModel] | None = None


def get_kb_ranker_model(model_dir: Path) -> KbRankerMicroModel | None:
    global _CACHED_KB_MODEL
    if is_slot_disabled(model_dir, "kb_ranker"):
        return None
    npz_path = model_dir / "kb_ranker_base.npz"
    if not npz_path.exists():
        return None
    mtime = npz_path.stat().st_mtime
    if _CACHED_KB_MODEL is not None and _CACHED_KB_MODEL[0] == mtime:
        return _CACHED_KB_MODEL[1]
    m = KbRankerMicroModel()
    if not m.load(model_dir):
        return None
    _CACHED_KB_MODEL = (mtime, m)
    return m


def train_kb_ranker_from_entries(entries: list[dict[str, Any]], model_dir: Path) -> dict[str, Any]:
    ranker = KbRankerMicroModel()
    fit_res = ranker.fit_from_kb(entries)
    if not fit_res.get("ok"):
        return fit_res
    saved = ranker.save(model_dir, extra_meta={"trainMs": fit_res["trainMs"]})
    global _CACHED_KB_MODEL
    _CACHED_KB_MODEL = None
    return {"ok": True, "model": "kb_ranker", "fit": fit_res, "saved": saved}


def write_models_manifest(model_dir: Path, slots_meta: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Write GW-Data/models/manifest.json conforming to dev_agent.MODEL_SLOT_SCHEMA_VERSION."""
    model_dir.mkdir(parents=True, exist_ok=True)
    mf = {
        "schemaVersion": "1.0",
        "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "engine": "pure_numpy_cpu_v1",
        "hardware": probe_hardware(),
        "slots": slots_meta,
    }
    fp = model_dir / "manifest.json"
    fp.write_text(json.dumps(mf, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "path": str(fp), "slots": list(slots_meta.keys())}


def _default_inference_stats() -> dict[str, Any]:
    return {
        "log_triage": {"calls": 0, "noiseFiltered": 0, "realIssues": 0},
        "kb_ranker": {"calls": 0, "supplemented": 0},
        "mcp_selector": {"calls": 0, "recovered": 0, "suggestions": 0},
        "error_recipe_matcher": {"calls": 0, "matched": 0},
        "change_impact_ranker": {"calls": 0, "highRiskFlagged": 0, "recommendations": 0},
        "ui_flow_anomaly_scorer": {"calls": 0, "flawsDetected": 0, "jitterFiltered": 0},
        "updatedAt": "",
    }


def get_inference_stats(model_dir: Path) -> dict[str, Any]:
    base = _default_inference_stats()
    fp = model_dir / "inference_stats.json"
    if fp.is_file():
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for k in list(base.keys()):
                    if k == "updatedAt":
                        continue
                    if isinstance(raw.get(k), dict):
                        for fk in base[k]:
                            base[k][fk] = int(raw[k].get(fk) or 0)
                base["updatedAt"] = str(raw.get("updatedAt") or "")
        except Exception:
            pass
    return base


def record_inference_stat(model_dir: Path, slot_id: str, **deltas: int) -> None:
    try:
        st = get_inference_stats(model_dir)
        if slot_id not in st or not isinstance(st[slot_id], dict):
            st[slot_id] = {"calls": 0}
        bucket = st[slot_id]
        for k, v in deltas.items():
            bucket[k] = int(bucket.get(k) or 0) + int(v or 0)
        st["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
        model_dir.mkdir(parents=True, exist_ok=True)
        (model_dir / "inference_stats.json").write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


# ==============================================================================
# 4. ErrorRecipeMatcher: maps runtime errors & UI flaws -> historical fixes/KB
# ==============================================================================
class ErrorRecipeMatcher:
    def __init__(self) -> None:
        self.vocab: dict[str, int] = {}
        self.idf: Any = None
        self.doc_matrix: Any = None
        self.records: list[dict[str, Any]] = []

    def fit_from_records(
        self,
        kb_entries: list[dict[str, Any]],
        dev_issues: list[dict[str, Any]] | None = None,
        episodes: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        corpus_recs: list[dict[str, Any]] = []
        seen_keys: set[str] = set()

        for e in (kb_entries or []):
            if not isinstance(e, dict):
                continue
            title = sanitize_log_text(str(e.get("title") or ""), limit=120)
            rule = sanitize_log_text(str(e.get("rule") or ""), limit=240)
            root_cause = sanitize_log_text(str(e.get("rootCause") or e.get("root_cause") or ""), limit=180)
            symptom = sanitize_log_text(str(e.get("symptom") or ""), limit=180)
            mod = str(e.get("module") or "general")
            rid = str(e.get("id") or title or f"kb_{len(corpus_recs)}")
            if not (title or rule) or rid in seen_keys:
                continue
            seen_keys.add(rid)
            corpus_recs.append({
                "id": rid,
                "title": title,
                "module": mod,
                "rootCause": root_cause or symptom,
                "fixRecipe": rule,
                "source": "golden_kb" if str(e.get("scope") or "golden") == "golden" else "local_kb",
                "_text": f"{mod} {title} {symptom} {root_cause} {rule}",
            })

        for iss in (dev_issues or []):
            if not isinstance(iss, dict):
                continue
            title = sanitize_log_text(str(iss.get("title") or ""), limit=120)
            msg = sanitize_log_text(str(iss.get("message") or ""), limit=180)
            rc = sanitize_log_text(str(iss.get("rootCause") or ""), limit=180)
            prop = sanitize_log_text(str(iss.get("proposal") or iss.get("verifyNote") or ""), limit=220)
            if not (title and (rc or prop)):
                continue
            rid = str(iss.get("id") or f"iss_{len(corpus_recs)}")
            if rid in seen_keys:
                continue
            seen_keys.add(rid)
            corpus_recs.append({
                "id": rid,
                "title": title,
                "module": str(iss.get("category") or "general"),
                "rootCause": rc or msg,
                "fixRecipe": prop or rc,
                "source": "dev_issue",
                "_text": f"{title} {msg} {rc} {prop}",
            })

        for ep in (episodes or [])[-120:]:
            if not isinstance(ep, dict):
                continue
            if str(ep.get("action") or "") == "prepare_context":
                continue
            if ep.get("ok", True) and int(ep.get("logErrorCount") or 0) == 0:
                continue
            top_iss = ep.get("logTopIssues") or []
            notes = sanitize_log_text(str(ep.get("notes") or ""), limit=180)
            if not top_iss or not notes:
                continue
            joined = sanitize_log_text(" ".join(str(x) for x in top_iss[:3]), limit=200)
            if any(noise in joined for noise in ("请先登录", "请使用 POST 调用 Streamable HTTP")):
                continue
            ep_id = str(ep.get("id") or f"ep_{len(corpus_recs)}")
            if ep_id in seen_keys:
                continue
            seen_keys.add(ep_id)
            corpus_recs.append({
                "id": ep_id,
                "title": joined[:80],
                "module": str(ep.get("module") or "dev_agent"),
                "rootCause": joined,
                "fixRecipe": notes,
                "source": "episode",
                "_text": f"{joined} {notes}",
            })

        if not corpus_recs:
            return {"ok": False, "error": "no_recipe_records"}

        docs_feats = [extract_features(r["_text"]) for r in corpus_recs]
        df: Counter[str] = Counter()
        for feats in docs_feats:
            for f in set(feats):
                df[f] += 1
        top_feats = [f for f, _ in df.most_common(4000)]
        self.vocab = {f: i for i, f in enumerate(top_feats)}
        V = len(self.vocab)
        N = len(corpus_recs)
        idf = np.zeros(V, dtype=np.float32)
        for f, idx in self.vocab.items():
            idf[idx] = float(math.log((N + 1.0) / (df[f] + 1.0)) + 1.0)
        self.idf = idf

        mat = np.zeros((N, V), dtype=np.float32)
        for i, feats in enumerate(docs_feats):
            cnt = Counter(feats)
            for f, c in cnt.items():
                idx = self.vocab.get(f)
                if idx is not None:
                    mat[i, idx] = (1.0 + math.log(c)) * idf[idx]
            norm = float(np.linalg.norm(mat[i]))
            if norm > 1e-8:
                mat[i] /= norm
        self.doc_matrix = mat
        self.records = [{k: v for k, v in r.items() if k != "_text"} for r in corpus_recs]
        ms = round((time.perf_counter() - t0) * 1000, 1)
        return {"ok": True, "recipeCount": N, "vocabSize": V, "trainMs": ms}

    def match(self, query_text: str, module: str = "", top_k: int = 3) -> list[dict[str, Any]]:
        if self.doc_matrix is None or self.idf is None or not self.records:
            return []
        q = sanitize_log_text(f"{module} {query_text}".strip(), limit=260)
        if not q:
            return []
        feats = extract_features(q)
        if not feats:
            return []
        vec = np.zeros(len(self.vocab), dtype=np.float32)
        cnt = Counter(feats)
        for f, c in cnt.items():
            idx = self.vocab.get(f)
            if idx is not None:
                vec[idx] = (1.0 + math.log(c)) * float(self.idf[idx])
        norm = float(np.linalg.norm(vec))
        if norm <= 1e-8:
            return []
        vec /= norm
        sims = self.doc_matrix @ vec
        mod_l = str(module or "").strip().lower()
        scored: list[tuple[float, dict[str, Any]]] = []
        for i, rec in enumerate(self.records):
            s = float(sims[i])
            if mod_l and mod_l in str(rec.get("module") or "").lower():
                s += 0.08
            if s >= 0.14:
                scored.append((s, rec))
        scored.sort(key=lambda x: x[0], reverse=True)
        out: list[dict[str, Any]] = []
        for s, rec in scored[:max(1, top_k)]:
            item = dict(rec)
            item["score"] = round(min(s, 0.999), 3)
            out.append(item)
        return out

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "error_recipe_matcher_base.npz"
        meta_path = model_dir / "error_recipe_matcher_meta.json"
        np.savez_compressed(npz_path, idf=self.idf, doc_matrix=self.doc_matrix)
        meta = {
            "model": "error_recipe_matcher",
            "version": "1.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "vocab": self.vocab,
            "records": self.records,
            "recipeCount": len(self.records),
            **(extra_meta or {}),
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "error_recipe_matcher_base.npz"
        meta_path = model_dir / "error_recipe_matcher_meta.json"
        if not npz_path.exists() or not meta_path.exists():
            return False
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            data = np.load(npz_path)
            self.vocab = {str(k): int(v) for k, v in (meta.get("vocab") or {}).items()}
            self.records = list(meta.get("records") or [])
            self.idf = data["idf"].astype(np.float32)
            self.doc_matrix = data["doc_matrix"].astype(np.float32)
            return bool(self.vocab and self.records)
        except Exception:
            return False


_CACHED_RECIPE_MODEL: tuple[float, ErrorRecipeMatcher] | None = None


def get_error_recipe_matcher(model_dir: Path) -> ErrorRecipeMatcher | None:
    global _CACHED_RECIPE_MODEL
    if is_slot_disabled(model_dir, "error_recipe_matcher"):
        return None
    npz_path = model_dir / "error_recipe_matcher_base.npz"
    if not npz_path.exists():
        return None
    mtime = npz_path.stat().st_mtime
    if _CACHED_RECIPE_MODEL is not None and _CACHED_RECIPE_MODEL[0] == mtime:
        return _CACHED_RECIPE_MODEL[1]
    m = ErrorRecipeMatcher()
    if not m.load(model_dir):
        _self_heal_corrupt_slot(model_dir, "error_recipe_matcher", "load_failed")
        return None
    _CACHED_RECIPE_MODEL = (mtime, m)
    return m


def train_error_recipe_matcher(
    kb_entries: list[dict[str, Any]],
    dev_issues: list[dict[str, Any]] | None,
    episodes: list[dict[str, Any]] | None,
    model_dir: Path,
) -> dict[str, Any]:
    matcher = ErrorRecipeMatcher()
    fit_res = matcher.fit_from_records(kb_entries, dev_issues, episodes)
    if not fit_res.get("ok"):
        return fit_res
    saved = matcher.save(model_dir, extra_meta={"trainMs": fit_res["trainMs"]})
    global _CACHED_RECIPE_MODEL
    _CACHED_RECIPE_MODEL = None
    return {"ok": True, "model": "error_recipe_matcher", "fit": fit_res, "saved": saved}


# ==============================================================================
# 5. ChangeImpactRanker: changed files -> risk level, coupled modules & tests
# ==============================================================================
_STRUCTURAL_IMPACT_PRIORS: list[tuple[str, dict[str, Any]]] = [
    ("server/mcp_gateway.py", {
        "modules": ["mcp_gateway", "dev_agent", "dialog_action"],
        "tests": ["tests/test_dev_agent.py", "contract_gate"],
        "hints": ["核验 MCP 工具契约门禁与 L2/L3 审批拦截"],
        "baseRisk": 0.72,
    }),
    ("server/dev_agent.py", {
        "modules": ["dev_agent", "micro_models", "ai_console"],
        "tests": ["tests/test_dev_agent.py", "tests/test_micro_models.py"],
        "hints": ["核验 prepare_context / deliver_and_verify 与模型飞轮状态"],
        "baseRisk": 0.68,
    }),
    ("server/micro_models.py", {
        "modules": ["micro_models", "dev_agent", "mcp_gateway"],
        "tests": ["tests/test_micro_models.py", "tests/test_dev_agent.py"],
        "hints": ["核验模型加载兜底、脱敏卫生门禁与回归回滚保护"],
        "baseRisk": 0.64,
    }),
    ("server/main.py", {
        "modules": ["http_api", "auth", "mcp_gateway"],
        "tests": ["tests/test_dev_agent.py", "contract_gate"],
        "hints": ["核验 HTTP 路由、鉴权与重启自动登录链路"],
        "baseRisk": 0.76,
    }),
    ("server/knowledge_base.py", {
        "modules": ["knowledge_base", "kb_ranker"],
        "tests": ["tests/test_dev_agent.py", "tests/test_micro_models.py"],
        "hints": ["核验 golden_kb 双写同步与 kb_ranker 即时刷新"],
        "baseRisk": 0.58,
    }),
    ("web/gw-ai-console.js", {
        "modules": ["ai_console", "ui_audit_4d"],
        "tests": ["node --check web/gw-ai-console.js", "ui_audit_4d"],
        "hints": ["同步递增 web/index.html 缓存版本号并执行 reload_ui + 4D 审计"],
        "baseRisk": 0.55,
    }),
    ("web/index.html", {
        "modules": ["frontend_shell", "ui_audit_4d"],
        "tests": ["ui_audit_4d", "reload_ui"],
        "hints": ["核验脚本加载顺序、版本号防缓存与首屏无报错"],
        "baseRisk": 0.52,
    }),
    ("web/app.js", {
        "modules": ["map_canvas", "ribbon", "layer_tree", "ui_audit_4d"],
        "tests": ["node --check web/app.js", "ui_audit_4d"],
        "hints": ["核验主工作区地图渲染、Ribbon 交互与右键菜单"],
        "baseRisk": 0.70,
    }),
]


class ChangeImpactRanker:
    def __init__(self) -> None:
        self.file_stats: dict[str, dict[str, Any]] = {}
        self.cochange: dict[str, dict[str, int]] = {}
        self.episode_count: int = 0

    def fit_from_episodes(self, episodes: list[dict[str, Any]], kb_entries: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        t0 = time.perf_counter()
        fstats: dict[str, dict[str, Any]] = {}
        co: dict[str, dict[str, int]] = {}

        for pat, info in _STRUCTURAL_IMPACT_PRIORS:
            fstats[pat] = {
                "runs": 1,
                "failures": 0,
                "uiFindings": 0,
                "logErrors": 0,
                "baseRisk": float(info["baseRisk"]),
                "modules": list(info["modules"]),
                "tests": list(info["tests"]),
                "hints": list(info["hints"]),
            }

        ep_used = 0
        for ep in (episodes or []):
            if not isinstance(ep, dict):
                continue
            files = [str(f).replace("\\", "/") for f in (ep.get("changedFiles") or []) if str(f).strip()]
            if not files:
                continue
            ep_used += 1
            failed = not bool(ep.get("ok", True))
            ui_f = int(ep.get("uiAuditFindings") or 0)
            log_e = int(ep.get("logErrorCount") or 0)
            for f in files:
                st = fstats.setdefault(f, {"runs": 0, "failures": 0, "uiFindings": 0, "logErrors": 0, "baseRisk": 0.35, "modules": [], "tests": [], "hints": []})
                st["runs"] += 1
                if failed:
                    st["failures"] += 1
                if ui_f > 0:
                    st["uiFindings"] += 1
                if log_e > 0:
                    st["logErrors"] += 1
            for i in range(len(files)):
                for j in range(len(files)):
                    if i == j:
                        continue
                    co.setdefault(files[i], {})[files[j]] = co.get(files[i], {}).get(files[j], 0) + 1

        self.file_stats = fstats
        self.cochange = co
        self.episode_count = ep_used
        ms = round((time.perf_counter() - t0) * 1000, 1)
        return {"ok": True, "trackedFiles": len(fstats), "episodeCount": ep_used, "trainMs": ms}

    def predict_impact(self, changed_files: list[str], top_k: int = 5) -> dict[str, Any]:
        norm_files = [str(f).replace("\\", "/").strip() for f in (changed_files or []) if str(f).strip()]
        if not norm_files:
            return {
                "engine": "micro_model",
                "riskLevel": "low",
                "riskScore": 0.0,
                "impactedModules": [],
                "recommendedTests": [],
                "verifyHints": [],
                "coupledFiles": [],
            }
        max_risk = 0.25
        mods: list[str] = []
        tests: list[str] = []
        hints: list[str] = []
        coupled: Counter[str] = Counter()

        def _add_unique(dst: list[str], vals: list[str]) -> None:
            for v in vals:
                if v and v not in dst:
                    dst.append(v)

        for f in norm_files:
            st = self.file_stats.get(f)
            if st is None:
                for k, v in self.file_stats.items():
                    if f.endswith(k) or k.endswith(f):
                        st = v
                        break
            if st is not None:
                runs = max(1, int(st.get("runs") or 1))
                fail_rate = float(st.get("failures") or 0) / runs
                ui_rate = float(st.get("uiFindings") or 0) / runs
                score = min(0.98, float(st.get("baseRisk") or 0.35) + 0.35 * fail_rate + 0.15 * ui_rate)
                max_risk = max(max_risk, score)
                _add_unique(mods, list(st.get("modules") or []))
                _add_unique(tests, list(st.get("tests") or []))
                _add_unique(hints, list(st.get("hints") or []))
            else:
                if f.startswith("server/") and f.endswith(".py"):
                    max_risk = max(max_risk, 0.50)
                    _add_unique(mods, ["server_backend"])
                    _add_unique(tests, ["py_compile", "contract_gate"])
                elif f.startswith("web/"):
                    max_risk = max(max_risk, 0.45)
                    _add_unique(mods, ["web_frontend"])
                    _add_unique(tests, ["ui_audit_4d", "reload_ui"])
            for cf, cnt in (self.cochange.get(f) or {}).items():
                if cf not in norm_files:
                    coupled[cf] += int(cnt)

        if len(norm_files) >= 5:
            max_risk = min(0.98, max_risk + 0.12)
        ui_cases: list[str] = []
        for f in norm_files:
            fl = f.lower()
            if any(k in fl for k in ("symbol", "color-picker", "theme-contract", "design-system")):
                _add_unique(ui_cases, ["symbol_workbench", "symbol_editor"])
            if "layout" in fl:
                _add_unique(ui_cases, ["layout"])
            if fl.startswith("web/") or "ui" in fl or "mcp_gateway" in fl:
                _add_unique(ui_cases, ["main"])
        if ui_cases:
            _add_unique(tests, ["gis_ui_gate_run"])

        risk_level = "high" if max_risk >= 0.68 else ("medium" if max_risk >= 0.45 else "low")
        return {
            "engine": "micro_model",
            "riskLevel": risk_level,
            "riskScore": round(max_risk, 3),
            "impactedModules": mods[:top_k],
            "recommendedTests": tests[:top_k],
            "uiGateCases": ui_cases[:4],
            "verifyHints": hints[:top_k],
            "coupledFiles": [k for k, _ in coupled.most_common(4)],
        }

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "change_impact_ranker_base.npz"
        meta_path = model_dir / "change_impact_ranker_meta.json"
        risks = np.array([float(v.get("baseRisk") or 0.35) for v in self.file_stats.values()], dtype=np.float32)
        np.savez_compressed(npz_path, base_risks=risks)
        meta = {
            "model": "change_impact_ranker",
            "version": "1.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "fileStats": self.file_stats,
            "cochange": self.cochange,
            "trackedFiles": len(self.file_stats),
            "episodeCount": self.episode_count,
            **(extra_meta or {}),
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "change_impact_ranker_base.npz"
        meta_path = model_dir / "change_impact_ranker_meta.json"
        if not npz_path.exists() or not meta_path.exists():
            return False
        try:
            _ = np.load(npz_path)["base_risks"]
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            self.file_stats = dict(meta.get("fileStats") or {})
            self.cochange = dict(meta.get("cochange") or {})
            self.episode_count = int(meta.get("episodeCount") or 0)
            return bool(self.file_stats)
        except Exception:
            return False


_CACHED_IMPACT_MODEL: tuple[float, ChangeImpactRanker] | None = None


def get_change_impact_ranker(model_dir: Path) -> ChangeImpactRanker | None:
    global _CACHED_IMPACT_MODEL
    if is_slot_disabled(model_dir, "change_impact_ranker"):
        return None
    npz_path = model_dir / "change_impact_ranker_base.npz"
    if not npz_path.exists():
        return None
    mtime = npz_path.stat().st_mtime
    if _CACHED_IMPACT_MODEL is not None and _CACHED_IMPACT_MODEL[0] == mtime:
        return _CACHED_IMPACT_MODEL[1]
    m = ChangeImpactRanker()
    if not m.load(model_dir):
        _self_heal_corrupt_slot(model_dir, "change_impact_ranker", "load_failed")
        return None
    _CACHED_IMPACT_MODEL = (mtime, m)
    return m


def train_change_impact_ranker(episodes: list[dict[str, Any]], kb_entries: list[dict[str, Any]] | None, model_dir: Path) -> dict[str, Any]:
    ranker = ChangeImpactRanker()
    fit_res = ranker.fit_from_episodes(episodes, kb_entries)
    if not fit_res.get("ok"):
        return fit_res
    saved = ranker.save(model_dir, extra_meta={"trainMs": fit_res["trainMs"]})
    global _CACHED_IMPACT_MODEL
    _CACHED_IMPACT_MODEL = None
    return {"ok": True, "model": "change_impact_ranker", "fit": fit_res, "saved": saved}


# ==============================================================================
# 6. UiFlowAnomalyScorer: scores UI/interaction flaws vs transient benign jitter
# ==============================================================================
_UI_ANOMALY_SEEDS: list[tuple[str, str]] = [
    ("click failed control not found target missing timeout", "flaw"),
    ("wait_for timeout visible selector never appeared", "flaw"),
    ("horizontal overflow scrollWidth exceeds clientWidth layout broken", "flaw"),
    ("dark theme contrast ratio too low unreadable text", "flaw"),
    ("modal blocked overlay intercepted click unresponsive button", "flaw"),
    ("click ok empty delta state unchanged no dialog no toast", "watch"),
    ("excessive scrollbar long panel clutter layout crowding", "flaw"),
    ("repeated retry selector miss friction high latency", "watch"),
    ("dialog close failed escape ignored stuck modal", "flaw"),
    ("click ok openDialogCount changed toast shown normal", "benign"),
    ("hover ok highlight rendered normal response", "benign"),
    ("inspect ok controls listed normal surface", "benign"),
    ("scroll ok viewport updated normal", "benign"),
    ("reload_ui ok page refreshed zero errors", "benign"),
    ("toast success saved completed normal", "benign"),
]


def record_ui_friction_event(model_dir: Path, event: dict[str, Any]) -> None:
    try:
        model_dir.mkdir(parents=True, exist_ok=True)
        fp = model_dir / "ui_friction.jsonl"
        clean = {
            "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
            "action": str(event.get("action") or "")[:40],
            "ok": bool(event.get("ok", True)),
            "label": str(event.get("label") or "watch")[:16],
            "text": sanitize_log_text(str(event.get("text") or ""), limit=200),
            "elapsedMs": round(float(event.get("elapsedMs") or 0.0), 1),
        }
        with fp.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(clean, ensure_ascii=False) + "\n")
    except Exception:
        pass


class UiFlowAnomalyScorer:
    CLASSES = ("benign", "watch", "flaw")

    def __init__(self) -> None:
        self.vocab: dict[str, int] = {}
        self.idf: Any = None
        self.weights: Any = None
        self.bias: Any = None

    def fit_from_signals(
        self,
        episodes: list[dict[str, Any]] | None = None,
        dev_issues: list[dict[str, Any]] | None = None,
        friction_path: Path | None = None,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        samples: list[tuple[str, str]] = list(_UI_ANOMALY_SEEDS)

        for ep in (episodes or [])[-120:]:
            if not isinstance(ep, dict):
                continue
            for f in (ep.get("uiFindingsSample") or []):
                txt = sanitize_log_text(str(f), limit=200)
                if txt:
                    lbl = "flaw" if ("high" in txt.lower() or "overflow" in txt.lower() or "contrast" in txt.lower()) else "watch"
                    samples.append((txt, lbl))

        for iss in (dev_issues or []):
            if not isinstance(iss, dict):
                continue
            cat = str(iss.get("category") or "").lower()
            if cat in ("ui", "ux", "layout", "interaction", "perf"):
                txt = sanitize_log_text(f"{iss.get('title') or ''} {iss.get('message') or ''}", limit=200)
                if txt:
                    lbl = "flaw" if str(iss.get("severity") or "").lower() in ("high", "medium") else "watch"
                    samples.append((txt, lbl))

        if friction_path is not None and friction_path.is_file():
            try:
                for ln in friction_path.read_text(encoding="utf-8", errors="ignore").splitlines()[-300:]:
                    ln = ln.strip()
                    if not ln:
                        continue
                    obj = json.loads(ln)
                    if isinstance(obj, dict) and obj.get("text"):
                        lbl = str(obj.get("label") or "watch")
                        if lbl in self.CLASSES:
                            samples.append((sanitize_log_text(str(obj["text"]), limit=200), lbl))
            except Exception:
                pass

        docs_feats = [extract_features(t) for t, _ in samples]
        df: Counter[str] = Counter()
        for feats in docs_feats:
            for f in set(feats):
                df[f] += 1
        top_feats = [f for f, _ in df.most_common(2500)]
        self.vocab = {f: i for i, f in enumerate(top_feats)}
        V = len(self.vocab)
        N = len(samples)
        C = len(self.CLASSES)
        cls_idx = {c: i for i, c in enumerate(self.CLASSES)}

        idf = np.zeros(V, dtype=np.float32)
        for f, idx in self.vocab.items():
            idf[idx] = float(math.log((N + 1.0) / (df[f] + 1.0)) + 1.0)
        self.idf = idf

        X = np.zeros((N, V), dtype=np.float32)
        y = np.zeros(N, dtype=np.int64)
        for i, (feats, (_, lbl)) in enumerate(zip(docs_feats, samples)):
            y[i] = cls_idx.get(lbl, 1)
            cnt = Counter(feats)
            for f, c in cnt.items():
                idx = self.vocab.get(f)
                if idx is not None:
                    X[i, idx] = (1.0 + math.log(c)) * idf[idx]
            norm = float(np.linalg.norm(X[i]))
            if norm > 1e-8:
                X[i] /= norm

        W = np.zeros((V, C), dtype=np.float32)
        b = np.zeros(C, dtype=np.float32)
        lr = 0.8
        reg = 1e-3
        Y_oh = np.eye(C, dtype=np.float32)[y]
        for _ in range(90):
            logits = X @ W + b
            logits -= logits.max(axis=1, keepdims=True)
            probs = np.exp(logits)
            probs /= probs.sum(axis=1, keepdims=True)
            diff = (probs - Y_oh) / float(N)
            W -= lr * (X.T @ diff + reg * W)
            b -= lr * diff.sum(axis=0)

        self.weights = W
        self.bias = b
        preds = np.argmax(X @ W + b, axis=1)
        train_acc = float((preds == y).mean()) if N else 0.0
        ms = round((time.perf_counter() - t0) * 1000, 1)
        return {"ok": True, "sampleCount": N, "vocabSize": V, "evalAccuracy": round(train_acc, 4), "trainMs": ms}

    def score_event(
        self,
        event_text: str,
        *,
        action: str = "",
        ok: bool = True,
        delta_empty: bool = False,
        elapsed_ms: float = 0.0,
        child_overflow: int = 0,
        zindex_occluded: int = 0,
        viewport_clipped: int = 0,
        pixel_diff_ratio: float = 0.0,
    ) -> dict[str, Any]:
        if self.weights is None or self.idf is None or not self.vocab:
            sev = "flaw" if not ok else ("watch" if delta_empty else "benign")
            return {"engine": "rule_fallback", "severity": sev, "score": 0.65 if sev != "benign" else 0.1, "suggestedAction": ""}
        enriched = f"{action} {'ok' if ok else 'failed'} {'empty delta' if delta_empty else ''} {event_text}".strip()
        feats = extract_features(sanitize_log_text(enriched, limit=220))
        vec = np.zeros(len(self.vocab), dtype=np.float32)
        cnt = Counter(feats)
        for f, c in cnt.items():
            idx = self.vocab.get(f)
            if idx is not None:
                vec[idx] = (1.0 + math.log(c)) * float(self.idf[idx])
        norm = float(np.linalg.norm(vec))
        if norm > 1e-8:
            vec /= norm
        logits = vec @ self.weights + self.bias
        logits = logits - float(logits.max())
        probs = np.exp(logits)
        probs = probs / float(probs.sum())
        p_benign, p_watch, p_flaw = float(probs[0]), float(probs[1]), float(probs[2])

        visual_hard_fail = (child_overflow > 0) or (zindex_occluded > 0) or (viewport_clipped > 0) or (pixel_diff_ratio > 0.03)
        if visual_hard_fail:
            p_flaw = p_flaw + 0.65
        elif not ok:
            p_flaw = p_flaw + 0.35
        elif delta_empty and action in ("click", "confirm", "dblclick"):
            p_watch = p_watch + 0.30
        if elapsed_ms >= 3500:
            p_watch = p_watch + 0.20
        tot_p = p_benign + p_watch + p_flaw
        if tot_p > 1e-8:
            p_benign, p_watch, p_flaw = p_benign / tot_p, p_watch / tot_p, p_flaw / tot_p

        if p_flaw >= max(p_watch, p_benign):
            sev, sc = "flaw", p_flaw
            if visual_hard_fail:
                hint = (
                    f"检测到硬性视觉/几何回归（overflow={child_overflow}, zOccluded={zindex_occluded}, "
                    f"clipped={viewport_clipped}, pixelDiff={round(pixel_diff_ratio * 100, 2)}%）："
                    "请先修复布局/令牌层级并用 gis_ui_gate_run 复测"
                )
            else:
                hint = "交互失败或存在明显布局/逻辑瑕疵：先 inspect 确认控件可见性与遮挡状态，必要时记入开发自检"
        elif p_watch >= p_benign:
            sev, sc = "watch", p_watch
            hint = "操作未产生预期界面变化或响应偏慢：建议核对目标控件状态与事件绑定"
        else:
            sev, sc = "benign", p_benign
            hint = ""
        return {
            "engine": "micro_model",
            "severity": sev,
            "score": round(sc, 3),
            "probs": {"benign": round(p_benign, 3), "watch": round(p_watch, 3), "flaw": round(p_flaw, 3)},
            "suggestedAction": hint,
        }

    def save(self, model_dir: Path, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        model_dir.mkdir(parents=True, exist_ok=True)
        npz_path = model_dir / "ui_flow_anomaly_scorer_base.npz"
        meta_path = model_dir / "ui_flow_anomaly_scorer_meta.json"
        np.savez_compressed(npz_path, idf=self.idf, weights=self.weights, bias=self.bias)
        meta = {
            "model": "ui_flow_anomaly_scorer",
            "version": "1.0",
            "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "classes": list(self.CLASSES),
            "vocab": self.vocab,
            **(extra_meta or {}),
        }
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        return {"npzPath": str(npz_path), "metaPath": str(meta_path), "sizeKb": round((npz_path.stat().st_size + meta_path.stat().st_size) / 1024.0, 1)}

    def load(self, model_dir: Path) -> bool:
        npz_path = model_dir / "ui_flow_anomaly_scorer_base.npz"
        meta_path = model_dir / "ui_flow_anomaly_scorer_meta.json"
        if not npz_path.exists() or not meta_path.exists():
            return False
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            data = np.load(npz_path)
            self.vocab = {str(k): int(v) for k, v in (meta.get("vocab") or {}).items()}
            self.idf = data["idf"].astype(np.float32)
            self.weights = data["weights"].astype(np.float32)
            self.bias = data["bias"].astype(np.float32)
            return bool(self.vocab and self.weights is not None)
        except Exception:
            return False


_CACHED_UI_ANOMALY_MODEL: tuple[float, UiFlowAnomalyScorer] | None = None


def get_ui_flow_anomaly_scorer(model_dir: Path) -> UiFlowAnomalyScorer | None:
    global _CACHED_UI_ANOMALY_MODEL
    if is_slot_disabled(model_dir, "ui_flow_anomaly_scorer"):
        return None
    npz_path = model_dir / "ui_flow_anomaly_scorer_base.npz"
    if not npz_path.exists():
        return None
    mtime = npz_path.stat().st_mtime
    if _CACHED_UI_ANOMALY_MODEL is not None and _CACHED_UI_ANOMALY_MODEL[0] == mtime:
        return _CACHED_UI_ANOMALY_MODEL[1]
    m = UiFlowAnomalyScorer()
    if not m.load(model_dir):
        _self_heal_corrupt_slot(model_dir, "ui_flow_anomaly_scorer", "load_failed")
        return None
    _CACHED_UI_ANOMALY_MODEL = (mtime, m)
    return m


def train_ui_flow_anomaly_scorer(
    episodes: list[dict[str, Any]] | None,
    dev_issues: list[dict[str, Any]] | None,
    model_dir: Path,
) -> dict[str, Any]:
    scorer = UiFlowAnomalyScorer()
    fit_res = scorer.fit_from_signals(episodes, dev_issues, friction_path=model_dir / "ui_friction.jsonl")
    if not fit_res.get("ok"):
        return fit_res
    saved = scorer.save(model_dir, extra_meta={"trainMs": fit_res["trainMs"], "evalAccuracy": fit_res["evalAccuracy"], "sampleCount": fit_res["sampleCount"]})
    global _CACHED_UI_ANOMALY_MODEL
    _CACHED_UI_ANOMALY_MODEL = None
    return {"ok": True, "model": "ui_flow_anomaly_scorer", "fit": fit_res, "saved": saved, "evalAccuracy": fit_res["evalAccuracy"]}


# ==============================================================================
# 7. Unified Model Registry: Self-Check / Self-Evolve / Self-Heal Protocol
# ==============================================================================
BUILTIN_MODEL_SPECS: list[dict[str, Any]] = [
    {
        "id": "log_triage",
        "name": "日志归因分诊",
        "desc": "过滤重启登录噪声，归因真实异常并关联黄金知识库",
        "file": "log_triage_base.npz",
        "metaFile": "log_triage_meta.json",
        "maxRegressionDrop": 0.03,
        "supportsOverlay": True,
    },
    {
        "id": "kb_ranker",
        "name": "KB 语义召回",
        "desc": "按任务意图跨模块语义补全防盲写知识库规则",
        "file": "kb_ranker_base.npz",
        "metaFile": "kb_ranker_meta.json",
        "maxRegressionDrop": 0.05,
        "supportsOverlay": False,
    },
    {
        "id": "mcp_selector",
        "name": "MCP 控件排序",
        "desc": "基于历史高频控件命中记录加速模糊控件匹配",
        "file": "mcp_selector_base.npz",
        "metaFile": "mcp_selector_meta.json",
        "maxRegressionDrop": 0.05,
        "supportsOverlay": False,
    },
    {
        "id": "error_recipe_matcher",
        "name": "报错修法匹配",
        "desc": "将日志报错与界面瑕疵自动映射到历史根因与已验证修法",
        "file": "error_recipe_matcher_base.npz",
        "metaFile": "error_recipe_matcher_meta.json",
        "maxRegressionDrop": 0.05,
        "supportsOverlay": False,
    },
    {
        "id": "change_impact_ranker",
        "name": "改动影响预警",
        "desc": "基于源码耦合与历史 Episode 预测改动风险与必跑回归",
        "file": "change_impact_ranker_base.npz",
        "metaFile": "change_impact_ranker_meta.json",
        "maxRegressionDrop": 0.05,
        "supportsOverlay": False,
    },
    {
        "id": "ui_flow_anomaly_scorer",
        "name": "界面瑕疵评分",
        "desc": "识别交互无响应、遮挡溢出与高摩擦瑕疵并过滤瞬时抖动",
        "file": "ui_flow_anomaly_scorer_base.npz",
        "metaFile": "ui_flow_anomaly_scorer_meta.json",
        "maxRegressionDrop": 0.05,
        "supportsOverlay": False,
    },
]

_CUSTOM_MODEL_SPECS: dict[str, dict[str, Any]] = {}


def register_model_slot(spec: dict[str, Any]) -> dict[str, Any]:
    """Register an additional pure-CPU micro-model slot into the unified self-check/evolve/heal registry."""
    sid = str(spec.get("id") or "").strip()
    if not sid:
        return {"ok": False, "error": "missing_slot_id"}
    entry = {
        "id": sid,
        "name": str(spec.get("name") or sid),
        "desc": str(spec.get("desc") or "自定义研发微模型"),
        "file": str(spec.get("file") or f"{sid}_base.npz"),
        "metaFile": str(spec.get("metaFile") or f"{sid}_meta.json"),
        "maxRegressionDrop": float(spec.get("maxRegressionDrop") or 0.05),
        "supportsOverlay": bool(spec.get("supportsOverlay", False)),
        "trainFn": spec.get("trainFn"),
        "isCustom": True,
    }
    _CUSTOM_MODEL_SPECS[sid] = entry
    return {"ok": True, "id": sid}


def list_registered_model_specs() -> list[dict[str, Any]]:
    out = [dict(s, isCustom=False) for s in BUILTIN_MODEL_SPECS]
    known = {s["id"] for s in out}
    for sid, sp in _CUSTOM_MODEL_SPECS.items():
        if sid not in known:
            out.append(dict(sp))
    return out


def _record_self_heal_event(model_dir: Path, slot_id: str, action: str, reason: str, ok: bool) -> None:
    try:
        model_dir.mkdir(parents=True, exist_ok=True)
        fp = model_dir / "self_heal_events.jsonl"
        rec = {
            "at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "slotId": slot_id,
            "action": action,
            "reason": str(reason)[:160],
            "ok": bool(ok),
        }
        with fp.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception:
        pass


def get_self_heal_events(model_dir: Path, limit: int = 12) -> list[dict[str, Any]]:
    fp = model_dir / "self_heal_events.jsonl"
    if not fp.is_file():
        return []
    out: list[dict[str, Any]] = []
    try:
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines()[-limit:]:
            ln = ln.strip()
            if not ln:
                continue
            obj = json.loads(ln)
            if isinstance(obj, dict):
                out.append(obj)
    except Exception:
        pass
    return list(reversed(out))


def snapshot_slot_lkg(model_dir: Path, slot_id: str) -> bool:
    """Save current valid .npz and _meta.json as LKG backup for unified self-healing."""
    specs = {s["id"]: s for s in list_registered_model_specs()}
    sp = specs.get(slot_id)
    if not sp:
        return False
    npz_fp = model_dir / sp["file"]
    meta_fp = model_dir / sp["metaFile"]
    if not npz_fp.is_file() or not meta_fp.is_file():
        return False
    try:
        lkg_dir = model_dir / "lkg"
        lkg_dir.mkdir(parents=True, exist_ok=True)
        (lkg_dir / sp["file"]).write_bytes(npz_fp.read_bytes())
        (lkg_dir / sp["metaFile"]).write_bytes(meta_fp.read_bytes())
        return True
    except Exception:
        return False


def restore_slot_lkg(model_dir: Path, slot_id: str, reason: str = "regression_guard") -> bool:
    """Restore slot weights from LKG backup and clear caches."""
    specs = {s["id"]: s for s in list_registered_model_specs()}
    sp = specs.get(slot_id)
    if not sp:
        return False
    lkg_dir = model_dir / "lkg"
    lkg_npz = lkg_dir / sp["file"]
    lkg_meta = lkg_dir / sp["metaFile"]
    if not lkg_npz.is_file() or not lkg_meta.is_file():
        _record_self_heal_event(model_dir, slot_id, "restore_lkg", f"{reason}:no_lkg", False)
        return False
    try:
        (model_dir / sp["file"]).write_bytes(lkg_npz.read_bytes())
        (model_dir / sp["metaFile"]).write_bytes(lkg_meta.read_bytes())
        clear_model_caches()
        _record_self_heal_event(model_dir, slot_id, "restore_lkg", reason, True)
        return True
    except Exception as ex:
        _record_self_heal_event(model_dir, slot_id, "restore_lkg", f"{reason}:{ex}", False)
        return False


def _self_heal_corrupt_slot(model_dir: Path, slot_id: str, reason: str) -> bool:
    return restore_slot_lkg(model_dir, slot_id, reason=f"corrupt:{reason}")


def validate_model_slot(model_dir: Path, slot_id: str, auto_heal: bool = True) -> dict[str, Any]:
    """Unified Self-Check + Self-Heal check for a single registered micro-model slot."""
    specs = {s["id"]: s for s in list_registered_model_specs()}
    sp = specs.get(slot_id)
    if not sp:
        return {"id": slot_id, "ok": False, "status": "unknown_slot", "healed": False}
    npz_fp = model_dir / sp["file"]
    meta_fp = model_dir / sp["metaFile"]
    if not npz_fp.is_file() or not meta_fp.is_file():
        return {"id": slot_id, "ok": False, "status": "missing", "healed": False}

    def _verify_once() -> tuple[bool, str]:
        try:
            meta = json.loads(meta_fp.read_text(encoding="utf-8"))
            if not isinstance(meta, dict):
                return False, "meta_not_dict"
            with np.load(npz_fp) as data:
                if not data.files:
                    return False, "empty_npz"
                for k in data.files:
                    _ = data[k].shape
            return True, "ok"
        except Exception as ex:
            return False, str(ex)[:120]

    ok, err = _verify_once()
    healed = False
    if not ok and auto_heal:
        if restore_slot_lkg(model_dir, slot_id, reason=f"self_check:{err}"):
            ok2, err2 = _verify_once()
            if ok2:
                ok, err, healed = True, "healed_from_lkg", True
            else:
                err = f"heal_failed:{err2}"
    return {
        "id": slot_id,
        "ok": ok,
        "status": "healthy" if ok else "corrupt",
        "healed": healed,
        "detail": err,
    }


def validate_all_models(model_dir: Path, auto_heal: bool = True) -> dict[str, Any]:
    """Run unified Self-Check (and optional LKG Self-Heal) across all registered micro-models."""
    items = [validate_model_slot(model_dir, s["id"], auto_heal=auto_heal) for s in list_registered_model_specs()]
    healthy = sum(1 for x in items if x.get("ok"))
    healed = sum(1 for x in items if x.get("healed"))
    hygiene = check_dataset_hygiene([model_dir / "log_triage_local_overlay.jsonl", model_dir / "ui_friction.jsonl"])
    return {
        "ok": healthy == len(items) and bool(hygiene.get("ok", True)),
        "healthyCount": healthy,
        "totalCount": len(items),
        "healedCount": healed,
        "privacyLeaks": int(hygiene.get("privacyLeaks") or 0),
        "slots": items,
    }


_STAGE_TOOL_MAP: dict[str, list[dict[str, str]]] = {
    "plan": [
        {"tool": "gis_dev_plan", "why": "登记真实数据 Schema、界面形态与原子切片验收清单"},
        {"tool": "gis_get_state", "why": "读取实时图层、要素数与打开弹窗，拒绝盲写"},
        {"tool": "gis_kb_query", "why": "召回目标模块黄金避坑规则与热路径"},
    ],
    "ui_shell": [
        {"tool": "gis_session_control(reload_ui)", "why": "前端/UI 改动免重启实时热刷新"},
        {"tool": "gis_dialog_action", "why": "打开目标弹窗并演示控件交互"},
        {"tool": "gis_canvas_action(capture_visual)", "why": "抓取真实像素截图并登记会话视觉凭证"},
    ],
    "slice_verify": [
        {"tool": "gis_run_command", "why": "在真机上执行单个原子业务切片并观察高亮演示"},
        {"tool": "gis_dev_ui_audit", "why": "执行 4D 硬红线几何与 4xx/JS 运行时自检"},
        {"tool": "gis_dev_plan(advance)", "why": "推进当前切片状态并留存验收证据"},
    ],
    "deliver": [
        {"tool": "gis_ui_gate_run", "why": "跑本机 Edge + Playwright + pixelmatch + axe-core 回归门禁"},
        {"tool": "gis_agent_deliver_and_verify", "why": "执行语法/CSS令牌/契约/视觉凭证硬门禁并签发哈希签章"},
    ],
}


def recommend_stage_tools(stage: str = "plan", intent: str = "") -> dict[str, Any]:
    st = str(stage or "plan").strip().lower()
    if st not in _STAGE_TOOL_MAP:
        low = str(intent or "").lower()
        if any(k in low for k in ("交付", "同步", "release", "回归")):
            st = "deliver"
        elif any(k in low for k in ("ui", "弹窗", "布局", "样式", "css", "界面")):
            st = "ui_shell"
        elif any(k in low for k in ("测试", "验证", "演示", "切片")):
            st = "slice_verify"
        else:
            st = "plan"
    return {"stage": st, "tools": list(_STAGE_TOOL_MAP[st])}
