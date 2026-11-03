"""Backtest the forecast model against the naive baseline.

uv run python -m surge_ml.backtest --synthetic     # synthetic dataset
uv run python -m surge_ml.backtest                 # real posts in DATABASE_URL
"""

import argparse
import sys

from surge_ml.dataset import RawPost, build_examples
from surge_ml.models import backtest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--synthetic", action="store_true", help="use the synthetic dataset")
    parser.add_argument("--channels", type=int, default=40)
    parser.add_argument("--posts", type=int, default=45, help="posts per channel (synthetic)")
    args = parser.parse_args(argv)

    raw: list[RawPost]
    if args.synthetic:
        from surge_ml.synthetic import generate

        raw = generate(channels=args.channels, posts_per_channel=args.posts)
    else:
        import psycopg

        from surge_ml.data import load_training_posts
        from surge_ml.settings import load_settings

        with psycopg.connect(load_settings().database_url) as conn:
            raw = load_training_posts(conn)

    examples = build_examples(raw)
    if len(examples) < 80:
        print(f"Not enough posts with full 8-day metrics to backtest ({len(examples)}; need 80).")
        return 1
    _, report = backtest(examples)
    print(report.table())
    return 0 if report.passes_gate else 2


if __name__ == "__main__":
    sys.exit(main())
