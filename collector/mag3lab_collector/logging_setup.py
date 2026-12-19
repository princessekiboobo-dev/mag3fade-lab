"""Logging setup: rotating file + console, UTC timestamps, no secrets."""

from __future__ import annotations

import logging
import logging.handlers
import sys
import time
from pathlib import Path


class UtcFormatter(logging.Formatter):
    converter = time.gmtime


def setup_logging(log_path: str | Path | None, level: str = "INFO", console: bool = True) -> logging.Logger:
    logger = logging.getLogger("mag3lab_collector")
    logger.setLevel(getattr(logging, str(level).upper(), logging.INFO))
    logger.propagate = False
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass

    formatter = UtcFormatter("%(asctime)sZ %(levelname)s %(name)s: %(message)s", "%Y-%m-%dT%H:%M:%S")
    formatter.converter = time.gmtime

    if log_path:
        path = Path(log_path).expanduser()
        path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.RotatingFileHandler(
            str(path), maxBytes=2_000_000, backupCount=3, encoding="utf-8"
        )
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

    if console:
        stream_handler = logging.StreamHandler(stream=sys.stderr)
        stream_handler.setFormatter(formatter)
        logger.addHandler(stream_handler)

    # HTTP libraries can be noisy at DEBUG; keep our logger at the chosen level.
    logging.getLogger("urllib3").setLevel(logging.WARNING)
    return logger
