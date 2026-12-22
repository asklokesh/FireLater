# Run FireLater with Docker Compose

This Compose stack runs the web application, API and background jobs, PostgreSQL, Redis, and SeaweedFS S3 storage on one machine. Install Docker with Compose v2 and start the engine. The default host ports are 3000, 3001, and 9000. If the native workspace is already running on this machine, it uses the same web and API ports.

## Start

```sh
./docker-start.sh
```

The script builds both applications and waits for readiness. The API starts after database migrations and creation of the attachments bucket. Open [the workspace](http://localhost:3000) and choose **Sign up** to create your organization. The Compose volumes hold their own data. The sample account created by the native launcher belongs to that launcher's database.

[The API documentation](http://localhost:3001/docs) lists operations. [The readiness endpoint](http://localhost:3001/ready) checks PostgreSQL and Redis. Compose publishes the web, API and S3 object endpoint on loopback. The SeaweedFS management ports stay inside the container network.

## Configure

On first start, the script writes generated database, Redis, object storage, JWT and encryption credentials to the owner-only file `.firelater/docker-keys.env`. Keep a protected backup of the active credentials alongside backups of the volumes. Changing the encryption key prevents decryption of saved provider and connector credentials.

Use `.env.docker` for local overrides. A private `.firelater/compose-local.env` takes precedence over that file when it exists. Both launch and stop use the same configuration. Explicit values in that file take precedence over the generated credentials. If using a fresh installation, remove sample secret values from the override file before the first start. Keep the current passwords for pre-existing volumes. Port changes also require matching browser-facing URLs, origin settings and a frontend rebuild.

| Setting | Purpose |
| --- | --- |
| `FRONTEND_PORT`, `BACKEND_PORT` | Host ports for the web and API |
| `NEXT_PUBLIC_API_URL` | API URL reachable from the user's browser, set at build time |
| `CORS_ORIGIN`, `APP_BASE_URL` | Allowed web origin and public application URL |
| `S3_PORT`, `S3_BIND_HOST` | Host port and bind address for object storage, defaulting to 9000 on loopback |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Storage credentials. Previous `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` settings are accepted as fallbacks. |
| `S3_PUBLIC_ENDPOINT` | Browser-reachable URL used for presigned object links, defaulting to http://localhost:9000 |
| `SENDGRID_API_KEY`, `EMAIL_FROM` | Optional outbound email delivery |
| `SLACK_DEFAULT_WEBHOOK_URL`, `TEAMS_DEFAULT_WEBHOOK_URL` | Optional notification destinations |

Users manage their own AI provider keys under **Ask FireLater** in the signed-in workspace.

The storage image is pinned to SeaweedFS 4.57. Its single-node S3 service creates the attachments bucket on startup and persists it in the `object_data` volume. Existing MinIO deployments need to copy their objects through the S3 API to this volume and verify the resulting keys and bytes before cutover. The old `minio_data` volume remains available for that transfer. [SeaweedFS release](https://github.com/seaweedfs/seaweedfs/releases/tag/4.57), [single-node S3 setup](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini).

## Operate

Run `./docker-start.sh` again after code or configuration changes. Run `./docker-stop.sh` to stop the project and preserve its named volumes. With the stack running, use the following to inspect service status and API logs.

```sh
docker compose --env-file .firelater/docker-keys.env --env-file .env.docker ps
docker compose --env-file .firelater/docker-keys.env --env-file .env.docker logs --tail 100 backend
```

Omit the second env-file argument if you have no overrides. For a managed deployment, supply the HTTPS application and API URLs, configure secure cookies and provision persistent database, Redis and object storage with backups.


## Optional model simulator

Add the following settings to the active Compose override file and run `./docker-start.sh`. The simulator joins the internal Compose network.

```dotenv
COMPOSE_PROFILES=lab
MODEL_SIMULATOR_URL=http://model-simulator:8080
```

In **Ask FireLater → Provider settings**, choose OpenAI, Claude or OpenRouter, enter `firelater-local-simulation` as the API key, and select the custom model `firelater-simulator`. Ask “Show my work” or “Create an incident titled Mobile handoff”. The assistant reads live workspace records or presents the usual confirmation before a write. Real keys use the provider's production endpoint. [Provider and capacity rehearsal](docs/RELEASE-LAB.md)

## Published images

The separate `docker-compose.prod.yml` starts the published images, runs the database migrations before the API and persists local attachments in the `uploads` volume. Set `VERSION` to a release tag and provide the database, Redis, JWT and encryption secrets. For upgrades from an older production Compose file, copy any existing files in the backend container's `/app/uploads` directory into the volume before replacing that container.

Published frontend images use the browser’s origin for API calls, session refresh and WebSocket connections. The web container forwards API paths to the backend when accessed directly. For a single public hostname, set `APP_BASE_URL` and `CORS_ORIGIN` to the public HTTPS origin. The optional `with-nginx` profile routes the web, API and SCIM requests through one address. Terminate TLS upstream or supply a TLS-enabled `NGINX_CONFIG` and certificates. Production sessions use Secure cookies.

For a deployment that intentionally serves the API on another hostname, set the repository’s `API_URL` variable before building the release image, then set `API_URL`, `APP_BASE_URL` and `CORS_ORIGIN` to their public deployment values.
