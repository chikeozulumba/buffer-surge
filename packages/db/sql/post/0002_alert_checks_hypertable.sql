-- alert_checks is a TimescaleDB hypertable on checked_at, kept 90 days (idempotent).
SELECT create_hypertable('alert_checks', 'checked_at', if_not_exists => TRUE, migrate_data => TRUE);
SELECT add_retention_policy('alert_checks', INTERVAL '90 days', if_not_exists => TRUE);
