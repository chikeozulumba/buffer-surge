import { defineRailway, image, preserve, project, redis, service, volume } from "railway/iac";

export default defineRailway(() => {
  const Redis = redis("Redis", { region: "europe-west4-drams3a" });
  Redis.deploy = {
    startCommand:
      '/bin/sh -c "rm -rf $RAILWAY_VOLUME_MOUNT_PATH/lost+found/ && exec docker-entrypoint.sh redis-server --requirepass $REDIS_PASSWORD --save 60 1 --dir $RAILWAY_VOLUME_MOUNT_PATH"',
  };
  Redis.networking = { privateNetworkEndpoint: "redis" };
  // BGE-M3 weights (~2.3 GB) plus model versions. 5 GB is the Hobby plan's maximum;
  // the ml service prunes old model versions and partial downloads to stay under it.
  const mlVolume = volume("ml-volume", {
    alerts: { usage: { "100": {}, "80": {}, "95": {} } },
    allowOnlineResize: true,
    region: "europe-west4-drams3a",
    sizeMB: 5000,
  });
  // Nightly pg_dump copies (apps/worker/src/db-backup.ts), a week kept.
  const backupVolume = volume("backup-volume", {
    alerts: { usage: { "100": {}, "80": {}, "95": {} } },
    allowOnlineResize: true,
    region: "europe-west4-drams3a",
    sizeMB: 5000,
  });
  const postgresVolume = volume("postgres-volume", {
    alerts: { usage: { "100": {}, "80": {}, "95": {} } },
    allowOnlineResize: true,
    region: "europe-west4-drams3a",
    sizeMB: 5000,
  });
  const redisVolume = volume("redis-volume", {
    alerts: { usage: { "100": {}, "80": {}, "95": {} } },
    allowOnlineResize: true,
    region: "europe-west4-drams3a",
    sizeMB: 5000,
  });
  const worker = service("worker", {
    build: {
      buildEnvironment: "V3",
      builder: "DOCKERFILE",
      dockerfilePath: "apps/worker/Dockerfile",
    },
    replicas: { "europe-west4-drams3a": 1 },
    volumeMounts: { "/backups": backupVolume },
    // Railway volumes are root-owned: run as root so pg_dump can write to /backups.
    env: {
      BACKUP_DIR: "/backups",
      BETTER_AUTH_SECRET: preserve(),
      BUFFER_CLIENT_ID: preserve(),
      BUFFER_CLIENT_SECRET: preserve(),
      DATABASE_URL: preserve(),
      ENCRYPTION_KEY: preserve(),
      NODE_ENV: preserve(),
      RAILWAY_DOCKERFILE_PATH: preserve(),
      RAILWAY_RUN_UID: "0",
      REDIS_URL: preserve(),
    },
  });
  const postgres = service("postgres", {
    source: image("timescale/timescaledb-ha:pg18"),
    replicas: { "europe-west4-drams3a": 1 },
    volumeMounts: { "/var/lib/postgresql/data": postgresVolume },
    env: {
      DATABASE_URL: preserve(),
      PGDATA: preserve(),
      POSTGRES_DB: preserve(),
      POSTGRES_PASSWORD: preserve(),
      POSTGRES_USER: preserve(),
      RAILWAY_RUN_UID: preserve(),
    },
  });
  const ml = service("ml", {
    build: {
      buildEnvironment: "V3",
      builder: "DOCKERFILE",
      dockerfilePath: "services/ml/Dockerfile",
    },
    replicas: { "europe-west4-drams3a": 1 },
    volumeMounts: { "/models": mlVolume },
    env: {
      DATABASE_URL: preserve(),
      MODEL_DIR: preserve(),
      OPENROUTER_API_KEY: preserve(),
      RAILWAY_DOCKERFILE_PATH: preserve(),
      REDIS_URL: preserve(),
      SURGE_EMBEDDER: preserve(),
      SURGE_LLM_MODE: preserve(),
    },
  });
  const api = service("api", {
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "apps/api/Dockerfile" },
    healthcheck: "/api/health",
    healthcheckTimeout: 60,
    preDeploy: "node packages/db/src/migrate.ts",
    replicas: { "europe-west4-drams3a": 1 },
    deploy: { restartPolicyMaxRetries: 5 },
    env: {
      BETTER_AUTH_SECRET: preserve(),
      BETTER_AUTH_URL: preserve(),
      BUFFER_CLIENT_ID: preserve(),
      BUFFER_CLIENT_SECRET: preserve(),
      DATABASE_URL: preserve(),
      ENCRYPTION_KEY: preserve(),
      NODE_ENV: preserve(),
      PORT: preserve(),
      RAILWAY_DOCKERFILE_PATH: preserve(),
      REDIS_URL: preserve(),
    },
  });

  return project("forcast", {
    resources: [
      worker,
      postgres,
      ml,
      api,
      Redis,
      mlVolume,
      postgresVolume,
      redisVolume,
      backupVolume,
    ],
  });
});
