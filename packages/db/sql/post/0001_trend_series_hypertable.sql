-- trend_series is a TimescaleDB hypertable on ts (idempotent).
SELECT create_hypertable('trend_series', 'ts', if_not_exists => TRUE, migrate_data => TRUE);
