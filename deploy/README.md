# Deploy — Telnyx Contact Center Deployment Wizard (`cc`)

`./deploy/cc` is a single, self-contained CLI that takes Contact Center from
zero to a running, Telnyx-wired deployment — on your laptop via Docker, or on
AWS / Azure / GCP via Terraform — through one interactive wizard. It also
manages the full day-2 lifecycle: status, logs, updates, Telnyx resource
repair, and teardown.

This document is the complete reference for the wizard: every command, every
target, every menu choice, and what happens under the hood. For a quick
start, see the [top-level README](../README.md#deployment-wizard-deploycc).

---

## Table of contents

- [Quick start](#quick-start)
- [Video AI and Vision](#video-ai-and-vision)
- [How the wizard works](#how-the-wizard-works)
- [Commands](#commands)
  - [`cc up`](#cc-up)
  - [`cc doctor`](#cc-doctor)
  - [`cc status`](#cc-status)
  - [`cc logs`](#cc-logs)
  - [`cc update`](#cc-update)
  - [`cc telnyx`](#cc-telnyx)
  - [`cc destroy`](#cc-destroy)
  - [`cc clean`](#cc-clean)
- [Deployment targets](#deployment-targets)
  - [Local (Docker)](#local-docker)
  - [AWS](#aws)
  - [GCP](#gcp)
  - [Azure](#azure)
- [Wizard steps in detail](#wizard-steps-in-detail)
- [Sizing](#sizing)
- [Non-interactive mode (CI, demos, re-install)](#non-interactive-mode-ci-demos-re-install)
- [Webhook tunnels (Local target only)](#webhook-tunnels-local-target-only)
- [Persistent state (`.cc-state.json`)](#persistent-state-cc-statejson)
- [File layout](#file-layout)
- [Troubleshooting](#troubleshooting)

---

## Quick start

```bash
git clone https://github.com/team-telnyx/telnyx-contact-center-shared.git telnyx-contact-center
cd telnyx-contact-center
./deploy/cc up          # walks you through everything, interactively
```

First run installs the wizard's own isolated Node dependency tree
(`deploy/cli/node_modules`, via `npm install` — never touches the main app's
`yarn.lock`), then launches the wizard. Requires Node.js `^22.13.0 || >=23.5.0`, which
`deploy/cli/package.json` declares so npm enforces it: `@inquirer/prompts` and
its packages ask for `>=23.5.0 || ^22.13.0 || ^20.17.0`, so the 22 line is
supported only from 22.13 onward and 23.0 through 23.4 are excluded entirely.
That still matches the Node 22 production image and every CI workflow (Node 20
reached end of life on 2026-04-30).

---

## Video AI and Vision

Video AI runs inside the normal Contact Center application launcher. Chromium
is its child process; a separate Video AI container is not required. Configure
both the instance and the published widget before testing a call.

### Deploy or upgrade the instance

| Installation | Required action |
| --- | --- |
| New single-node Local, AWS, GCP or Azure deployment | Run `./deploy/cc up` from the intended release. The image includes Chromium and FFmpeg; the deployment applies the Chromium sandbox policy, private recording storage and a 60-second stop timeout. |
| Existing wizard-managed single-node deployment | Keep `deploy/.cc-state.json` and the existing environment, update the checkout and run `./deploy/cc update`. Back up existing container-local recordings before adding their persistent mount. Do not use `--fresh` or delete volumes for an upgrade. |
| Compose deployment | Use the current image and deployment definitions with `./docker/deploy.sh production`. Preserve private recordings and existing configuration. |
| Custom container or CI/CD deployment | Persist the container options below in the deployment and rollback configuration. Recreate the application container; changing `.env` or restarting the same container does not apply security options or new mounts. |
| Local development without Docker | Run `yarn install`, configure `.env.local`, initialize PostgreSQL with `yarn ensure:pg`, and use `yarn dev`. Puppeteer needs its installed browser or `VIDEO_AI_CHROMIUM_PATH`; FFmpeg/FFprobe are needed for recording composition fallback. |
| AWS HA / multiple application hosts | Video AI starts disabled. Complete the HA prerequisites below before enabling it. An app-only update does not apply Terraform networking changes or provision shared storage. |

Use `yarn dev` or `yarn start`, which invoke the application launcher; direct
`next dev` or `next start` bypass integrated Video AI. The normal schema initializer
must complete. PostgreSQL and `TELNYX_API_KEY` must be configured server-side.
For a single-node deployment, these values make the defaults explicit:

```dotenv
PROCESS_ROLE=all
VIDEO_CONFERENCE_AI_ENABLED=true
VIDEO_VISION_ENABLED=true
VIDEO_AI_WORKER_CAPACITY=2
```

Leave `VIDEO_AI_EXTERNAL_WORKER` and `VIDEO_AI_CONTROL_URL` unset. Remove obsolete
`VIDEO_AI_LOCAL_WORKER` settings. Keep credentials out of `NEXT_PUBLIC_*` variables.
The `worker` process role can also run Video AI; `web` and `streaming` do not.
Capacity is a configured limit, not a certified number of concurrent production calls.

For custom single-host containers, copy the checked-in policy to the Docker host:

```sh
sudo install -d -m 0755 /opt/contact-center
sudo install -m 0644 docker/production/chromium-seccomp.json /opt/contact-center/chromium-seccomp.json
docker volume create cc-video-recordings
```

Add these options to the existing app container creation command, preserving its
existing environment, network, ports and other mounts:

```sh
--security-opt seccomp=/opt/contact-center/chromium-seccomp.json \
--stop-timeout 60 \
--mount type=volume,source=cc-video-recordings,target=/app/.data/video-recordings
```

Use the installation's existing private recording volume if one is already present.
Preserve recordings before introducing a mount over their directory. No public relay
port or `SYS_ADMIN` capability is needed. Do not disable the Chromium sandbox.
The host must permit the sandbox's unprivileged user namespaces.
If migrating from an external video worker, remove its overrides and stop that legacy
worker during the same planned migration to avoid duplicate capacity.

Finish or drain active calls before updates. The current AWS/GCP/Azure update paths
use forced container removal even though they configure a 60-second stop timeout.
For a custom deployment, stop gracefully with `docker stop` before removal and retain
the private volume through updates and rollbacks. A timeout alone does not make
`docker rm -f` graceful.

### HA prerequisites

On every enabled node, mount the same private NFS/EFS or other supported shared
filesystem and configure `/opt/cc/node.env`, using that node's own assigned private IP:

```dotenv
VIDEO_CONFERENCE_AI_ENABLED=true
VIDEO_AI_PRIVATE_IP=10.0.1.7
VIDEO_AI_CONTROL_PORT=3092
CC_VIDEO_RECORDINGS_PATH=/mnt/cc-private-video
```

The address above is illustrative. A host-local Docker volume or S3 bucket does not
replace the shared recording filesystem. Restrict its access to the application.
Allow the relay TCP port only between application nodes in the private security group.
Apply the HA Terraform `video_ai_control_port` networking change before enabling it;
keep its value aligned with node configuration. The wizard checks address assignment
and mount type, but cannot prove network connectivity or that mounts use the same export.
It does not provision shared recording storage. Verify relay connectivity and recording
playback from another node. Leave `VIDEO_CONFERENCE_AI_ENABLED=false` if this media
infrastructure is not ready. Single-node installations do not need these HA settings.

### Configure and publish the widget

1. Prepare a source assistant with primary and fallback models verified by the
   application's Vision capability checks. GPT Live cannot use buffered Vision.
   For an avatar, select compatible Telnyx TTS. Resolve publication errors for
   unsupported workflow, telephone transfer, delegation or custom client tools.
2. Create an enabled fallback queue with the Video channel. Enable Video capacity
   and queue membership for agents who will receive handoffs.
3. In **Admin → Web Widgets**, enable **Voice & Video Call**. Under **Video**, choose
   **Start the video call with → AI assistant**, the fallback queue and Video AI
   assistant. For human-first calls, use queue routing and enable agent invitations.
4. Optionally enable a Telnyx avatar. Set **Vision → Uploaded images and live video**
   for camera/screen analysis, or **Uploaded images only**. Add a Vision tool to the
   assistant or enable **Add Vision tool on publish** for the managed video profile.
5. Configure allowed Vision sources, selection and agent controls. Enable screen
   sharing when required. Recording and Vision consent are separate settings.
6. Set the allowed website origin and **Publish**. Publication creates and verifies
   a dedicated profile. Use **Check published assistant profiles** and republish after
   source changes. Test a new call through **Test the published video widget** or an
   allowed HTTPS site. The Studio visual preview is not a live acceptance test.

For Messaging images, separately enable **Channels → Allow images in AI chat**, select
an image-capable chat assistant, publish and start a new chat. Video Vision settings
or a Vision tool alone do not enable chat uploads. With **Persist session**, a refresh
may resume the old chat revision; end it and start a new conversation for verification.

### Verify and troubleshoot

1. Check `/api/health`, then inspect authorized application logs for
   `video_ai_runtime_state` reaching `ready`. Web health does not verify Chromium,
   avatar media or Vision.
2. In an authorized database session, inspect only non-secret readiness fields:

   ```sql
   SELECT id, capacity, active, heartbeat_at,
          now() - heartbeat_at AS heartbeat_age
   FROM cc_video_ai_workers
   ORDER BY heartbeat_at DESC;
   ```

   Confirm the heartbeat advances, is less than 15 seconds old and `active < capacity`.
3. Start a fresh published-widget call. Verify audible replies and moving avatar
   video when enabled; a static portrait or room join alone is insufficient.
4. Explicitly allow AI access to a camera or shared screen in the call. Browser camera
   permission alone does not grant AI consent. Show a harmless random code/shape,
   verify the answer, then revoke access. Allow approximately 10.5 seconds for source
   transitions. Test uploads separately when enabled.
5. End the call and check its recent video history. If recording is enabled, allow
   asynchronous composition and verify authorized playback. On HA, check every node.

For **The video assistant service is unavailable**, check the launcher, process role,
flags, capacity and worker heartbeat. A Chromium **No usable sandbox!** error requires
checking the running container's `HostConfig.SecurityOpt`, host namespace policy and
persistent container settings; an image-only update is insufficient. If Vision is
unavailable at publication, resolve model/tool validation. If a connected assistant
cannot see a source, check the published mode, allowed source, explicit AI consent and
current selection. Never include room tokens, worker capabilities, account keys or
image payloads in diagnostic output.

---

## How the wizard works

`cc up` runs a linear sequence of steps (see
[Wizard steps in detail](#wizard-steps-in-detail)). Every step's answer is
persisted to `deploy/.cc-state.json` as soon as it's given, so:

- **Nothing is created before you've answered every prompt and reached the
  provisioning step** — the intro screen says exactly this, and it's true:
  Telnyx resources, cloud infrastructure, and containers are all created
  only after consent + target + size + region + params + preflight all pass.
- **Ctrl-C or a crash is always resumable.** Re-run `./deploy/cc up` and the
  wizard detects an incomplete deployment (consent given, but the `summary`
  step never completed) and offers to resume from the next incomplete step,
  reusing every answer you already gave instead of re-asking.
- Every external write (Telnyx API calls, `terraform apply`, `docker compose
  up`) is idempotent where technically possible — Telnyx resources are
  find-by-name upserts, so a resumed or re-run bootstrap step never
  duplicates a voice app, SIP connection, or phone number.

---

## Commands

### `cc up`

```bash
./deploy/cc up
./deploy/cc up --non-interactive --config deploy/cc.answers.json
```

Runs (or resumes) the full interactive deployment wizard. See
[Wizard steps in detail](#wizard-steps-in-detail) for what each step asks,
and [Non-interactive mode](#non-interactive-mode-ci-demos-re-install)
for scripted/CI runs.

#### Reinstalling the same environment

Keep `deploy/.cc-state.json`, `deploy/.cc-telnyx-secrets.json` and the runtime
configuration. Run `./deploy/cc up` with the same deployment name, target and
cloud scope. For Docker Compose on a VM, select **Local**. The wizard matches
`POSTGRES_VOLUME_NAME` in `docker/production/.env` to the deployment name
and keeps the database password. Restore the matching file from backup if
the volume survived but the credentials are missing. For cloud deployments,
retain the Terraform state and access to the provider's secrets.

The same owner email keeps its original bootstrap password. Changing the
password in the portal takes precedence. A reinstall cannot recover a lost
login or repair a database password that was already out of sync.

The wizard checks the saved number against Telnyx inventory. Without a saved
number, it checks the deployment's default flow and asks you to choose if
several numbers are assigned. A reinstall of an unnumbered deployment stays
unnumbered. To add a number later, run `./deploy/cc telnyx`.

- Use `./deploy/cc up --reuse-number +14155550123` with your own E.164 number
  to keep an owned number after a clean install. It must be unassigned or
  already attached to this deployment. The wizard will never buy a replacement.
- Use `./deploy/cc up --no-number` to skip purchases even on a first install.
- If an order was interrupted, verify its status in Telnyx before retrying.
  The wizard records the requested number before placing the order and
  stops if it cannot verify ownership. Keep the state file during recovery.

#### Recovering from a Default Call Flow SIP subdomain conflict

If Telnyx returns HTTP 422 with `has already been taken` for
`/inbound/sip_subdomain`, keep the Voice API applications and their numbers.
Update the installer and rerun `./deploy/cc up --reuse-number +14155550123`
with your actual owned number. Use the same deployment name and target.

The webhook still ends in the seeded flow UUID. The SIP address comes from
the linked Voice API application. The installer preserves an existing label
and receive policy, fills an empty label using the application ID, and
generates a unique label for a new application. Check the value under
**Inbound** in the Telnyx portal. Call Generator and new workflow agent
transfers use that address. Review any previously saved transfer tools or
external SIP routes separately before testing them.

### `cc doctor`

```bash
./deploy/cc doctor
```

Runs every preflight check for the current (or a not-yet-started) target —
Docker, Docker Compose, ports, `psql`, Telnyx API key validity, Telnyx
account balance, `cloudflared`, and for cloud targets: Terraform version,
provider CLI (`aws`/`gcloud`/`az`) presence and auth, IAM/quota checks. **No
changes are made** — it's a pure read-only diagnostic, useful before your
first `cc up` or when something in a later step failed and you want to
re-verify your environment without re-running the whole wizard.

If a `TELNYX_API_KEY` env var isn't set, `doctor` prompts for one on a TTY
(Enter to skip that check) or just skips it with a hint in a non-TTY
context.

### `cc status`

```bash
./deploy/cc status
```

- **Local target:** shows `docker compose ps` output for the stack.
- **AWS / GCP / Azure:** shows live cloud status — instance/VM state,
  public IP or load-balancer address, TLS certificate issuance state (ACM /
  Google-managed cert / Application Gateway Key Vault cert), database
  reachability, and the app's health-check result. Never throws; failures
  in individual checks are reported inline rather than aborting the whole
  command.

### `cc logs`

```bash
./deploy/cc logs
./deploy/cc logs -f          # or --follow, stream continuously
```

Shows `docker compose logs` for the app stack. Currently local-target only
(the Local target is where a laptop deployment's logs matter most — cloud
targets are typically monitored through your own log aggregation once
live).

### `cc update`

```bash
./deploy/cc update
```

Rebuilds the app image from your **current working tree** and reships it to
whatever infrastructure this deployment already has — **without touching
that infrastructure at all**. No `terraform apply`, no instance/network/
database changes for cloud targets; for Local, just `docker compose up
--build` (only ever replaces the app container, never the Postgres volume
or network).

This is the deliberate scope boundary versus `cc up`: `cc up` can
create/resize infrastructure, `cc update` only ever ships new application
code onto infra that already exists. If you need an actual infra change
(bigger instance, different region, HA topology), that's `cc destroy` +
a fresh `cc up` — `cc update` intentionally cannot do that.

Per target, this uses:

| Target | Mechanism |
|---|---|
| Local | `docker compose up --build` |
| AWS | Build image → upload artifact to S3 → SSM RunCommand deploys it on the instance(s) (rolling, one at a time, for HA) |
| GCP | Build image → upload artifact to GCS → `gcloud compute ssh --tunnel-through-iap` runs the deploy script |
| Azure | Build image → upload artifact to Blob Storage → `az vm run-command invoke` runs the deploy script |

### `cc telnyx`

```bash
./deploy/cc telnyx
./deploy/cc telnyx --no-number          # skip phone number search/purchase
./deploy/cc telnyx --country GB         # country code for number search (default US)
```

Standalone re-run/repair of the Telnyx bootstrap step for an **existing**
deployment — works for every target (Local, AWS, GCP, Azure). Every
resource it touches (outbound voice profile, voice app, WebRTC SIP
connection, Default Call Flow voice app, phone number) is created via a
find-by-name upsert, so this is always safe to re-run: it repairs anything
missing (e.g. you deleted the voice app by hand in the Telnyx portal) and
picks up a phone number if one hasn't been assigned yet, without touching
or duplicating anything that already exists.

If Telnyx bootstrap produces new config values (a freshly created/repaired
resource id), `cc telnyx` automatically merges them into the deployment's
env store (`docker/production/.env` for Local, the cloud provider's
secret/Key Vault store for AWS/GCP/Azure) and **rebuilds + reships the app**
so the change actually takes effect — `NEXT_PUBLIC_*`/`TELNYX_*` values are
baked into the image at build time, so there's no lighter "just restart"
path.

### `cc destroy`

```bash
./deploy/cc destroy         # stop containers / tear down cloud infra (double-confirmed)
./deploy/cc destroy -v      # Local only: also delete data volumes (DESTRUCTIVE, double-confirmed)
```

- **Local:** stops the Docker Compose stack (`-v` also deletes the Postgres
  data volume, media, logs). Also stops any auto-started Cloudflare quick
  tunnel process.
- **AWS:** tears down all Terraform-managed infrastructure (EC2, RDS, VPC,
  ALB, S3, Secrets Manager) via `terraform destroy`, then offers to delete
  the ACM certificate too (only if this wizard run requested a *new*
  certificate for this deployment — never a shared/pre-existing one).
- **GCP:** tears down all Terraform-managed infrastructure (Compute Engine,
  Cloud SQL, VPC, GCS bucket, Secret Manager) via `terraform destroy`. The
  CLI proactively reconciles Terraform state before destroying (see
  [Troubleshooting](#troubleshooting)) so partial-state retries and known
  GCP backend race conditions (Cloud SQL database/user deletion, VPC
  Service Networking Connection teardown) don't block the run.
- **Azure:** tears down all Terraform-managed infrastructure (VM, Postgres
  Flexible Server, VNet, Storage Account, Key Vault) via `terraform
  destroy`, and also purges the soft-deleted Key Vault afterward so a
  same-named `cc up` later doesn't collide with it.

After infra teardown (or immediately, for Local), you're offered a
**separate** confirmation to also clean up this deployment's Telnyx
resources (voice app, outbound voice profile, WebRTC SIP connection,
Default Call Flow voice app) — kept separate from infra teardown because
they're independent failure domains. Releasing the phone number itself is a
**third**, even more explicit opt-in, since release is permanent (the
number returns to Telnyx's general pool).

`terraform destroy` is always safe to re-run against a partial state — if a
destroy run fails partway through, just run `cc destroy` again.

### `cc clean`

```bash
./deploy/cc clean
```

Resets a `deploy/` checkout back to a fresh-clone state — removes
`.cc-state.json`, `.cc-credentials.txt`, `.cc-telnyx-secrets.json`,
`docker/production/.env`, `.cc-tunnel.log`, `cc.answers.json`, and each AWS
Terraform root's `cc.auto.tfvars.json` / `terraform.tfstate(.backup)` /
`.terraform/` / `.terraform.lock.hcl`.

**Every file is backed up first.** Everything found is copied into
`deploy/.cc-backups/backup_<timestamp>/` (path preserved relative to the
repo root) and only removed after the copy is verified — so a mistaken `cc
clean` is always recoverable, and if you ran it instead of `cc destroy`
while real cloud infra was still up, the Terraform state backup is enough
to finish a `cc destroy` later.

If a `terraform.tfstate` file still tracks live resources, you get a loud
warning and the confirmation default flips from yes to no — deleting that
file without destroying first orphans the infrastructure it tracks.

**Use `cc destroy` to tear down real infrastructure. Use `cc clean` only to
reset local wizard artifacts** (e.g. after a state file got corrupted, or
you want to start a brand-new deployment in the same checkout).

---

## Deployment targets

Run `cc up` and the first prompt is **"Where do you want to deploy Contact
Center?"** — the menu offers four fully-implemented targets:

| Target | Menu label | Notes |
|---|---|---|
| **Local** | `Local machine (Docker Desktop / Docker Engine) — dev & evaluation` | Dev/eval on your own machine |
| **AWS** | `AWS (EC2 + EIP + Route53 optional)` | from ~$30/mo (t3a.medium) |
| **Azure** | `Azure (VM + Public IP)` | |
| **GCP** | `GCP (Compute Engine)` | |

### AWS and GCP resource names

S3 bucket names are shared across accounts within an AWS partition. Cloud
Storage bucket names are global. RDS identifiers must be unique in the
selected account and region, and Cloud SQL instance names in the project.

Before asking you to apply a plan, `cc up` checks new bucket names with
HTTP HEAD and queries the database service with `rds:DescribeDBInstances`
or `cloudsql.instances.list`. It checks a randomly suffixed alternative
for each confirmed conflict and combines the changes into one revised
plan. These checks do not reserve names. If creation loses a race, keep
the Terraform state and resume with `./deploy/cc up`.

The wizard preserves tracked names and stops before replacing a bucket or
database. If a saved resource or a database tagged for this deployment is
missing from Terraform state, restore the matching state before retrying.
For conflicts involving other resources such as IAM roles or secrets,
check the account or project and use a distinct deployment name for a new stack.

### Local (Docker)

Runs the full stack (app + Postgres) as Docker containers on your own
machine via `docker compose`. No cloud account, no Terraform, no cost
beyond your own hardware. Best for development, evaluation, and demos.

The wizard prompts for:

| Field | Why |
|---|---|
| Deployment name | Used to name Telnyx resources (voice app, SIP connection, number) |
| Public domain | Optional — leave blank to auto-start a Cloudflare quick tunnel (see [Webhook tunnels](#webhook-tunnels-local-target-only)) |
| Owner admin email/password | Seeds the first owner account (auto-generated password if left blank) |
| Telnyx API key | Used for the Telnyx bootstrap step (voice app, number, SIP connection) |

Sizing is skipped entirely for Local — always single-node/small. Region is
skipped too — there's no cloud region for your own laptop.

If port 5432 (or another required port) is already taken — commonly by a
Postgres you already run locally — the wizard offers to either run the
bundled Postgres container on a different host port, or point Contact
Center at your existing Postgres instead (with a live connection probe and
protection against silently overwriting an existing `contact_center`
database).

`docker/production/.env` gets every value the app needs
(`NEXTAUTH_SECRET`, `POSTGRES_PASSWORD`, `SECRETS_ENCRYPTION_KEY`, Telnyx
resource ids, …) auto-generated and written for you.

### AWS

Provisions via Terraform: EC2 instance(s), VPC, an Elastic IP (single-node)
or Application Load Balancer + ACM certificate (HA/multi-node or opt-in on
single-node), RDS Postgres, S3 for artifact/media storage, and Secrets
Manager for the app's runtime secrets.

Instances require IMDSv2 (`http_tokens = "required"`). IMDSv1 answers an
unauthenticated GET, so any server-side request forgery reaching the metadata
address could read the instance role's credentials; IMDSv2 needs a PUT for a
token first, which a forged GET cannot make. The hop limit is 2 rather than the
default 1 because the application runs in a container and its metadata requests
cross the Docker bridge — at the default it would lose the instance role it
falls back to for S3 when `STORAGE_ACCESS_KEY` is unset. GCP and Azure need no
equivalent setting: both metadata services already require a request header
that a plain forged GET cannot set.

The wizard additionally asks for/handles:

- **Region** — a curated fast-path menu (`eu-central-1`, `eu-west-1`,
  `us-east-1`, `us-east-2`, `us-west-2`, or "Other" to type any AWS region
  code).
- **Admin SSH access** — auto-resolved, never asked: the wizard opens port
  22 only to AWS's own published EC2 Instance Connect IP range for the
  chosen region, so the EC2 console's browser "Connect" button works
  without exposing SSH to the whole internet.
- **HTTPS (ALB + ACM)** — for single-node, you're asked whether to front
  the deployment with an Application Load Balancer + ACM certificate (an
  existing certificate covering your domain is auto-discovered and offered
  first; otherwise a new one is requested and DNS-validated automatically
  if the domain's hosted zone lives in the same AWS account). HA/multi-node
  always requires it. Declining means plain HTTP directly on the instance —
  your own reverse proxy/CDN would need to handle TLS.
- **Route53 DNS** — if your domain's hosted zone is found in this AWS
  account, the wizard offers to manage the A/alias record automatically;
  otherwise it prints the exact record to create by hand.
- **Portainer agent (opt-in)** — install a Portainer *agent* only (no
  bundled Portainer server) so you can manage the node(s) from your own
  existing Portainer instance.

**Preflight for AWS additionally checks:** Terraform >= 1.7, AWS CLI
credentials (`aws sts get-caller-identity`), a full IAM permission
precheck against the exact actions Terraform will need (see
`deploy/terraform/aws-required-policy.json` for the reference policy), and
EIP quota headroom for the chosen topology/node count.

If `aws sts get-caller-identity` works after `aws login` but Terraform
reports `No valid credential sources found`, the AWS provider may need a
[process credentials profile](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html).
For a login in the `default` profile, add a separate profile in `~/.aws/config`
and run `AWS_PROFILE=cc-terraform ./deploy/cc up`. Adjust the source
profile and region to match your session.

```ini
[profile cc-terraform]
region = us-east-2
credential_process = aws configure export-credentials --profile default --format process
```

Sizing determines topology automatically: **Small/Medium → single-node**,
**Large → multi-node/HA** (ALB + ACM become mandatory, one deploy per node
rolled out sequentially).

### GCP

Provisions via Terraform: a Compute Engine instance, VPC, Cloud SQL
(Postgres), a GCS bucket for storage, and Secret Manager for runtime
secrets. Phase 1/2 scope — single-node only, no HA/multi-node root yet.

The wizard additionally asks for:

- **GCP project id** — must already exist (the wizard never creates
  projects); looped until non-empty, since Terraform has no safe default
  and creating billable resources in the wrong project is a far worse
  failure mode than one extra prompt.
- **Region** — a curated fast-path menu (`us-central1`, `us-east1`,
  `us-west1`, `europe-west1`, `europe-west3`, or "Other").
- **Zone** — within the chosen region, for the Compute Engine instance
  (defaults to `<region>-a`, editable).
- **HTTPS Load Balancer (opt-in)** — a global HTTPS Load Balancer +
  Google-managed SSL certificate for your domain. Declining (the Phase 1/2
  default) means plain HTTP directly on the instance's public IP.
- **Cloud DNS automation** — only runs if you opted into the Load
  Balancer: if a Cloud DNS managed zone matching your domain is found in
  the project, the wizard offers to create/overwrite the A record
  automatically.
- **Portainer agent (opt-in)** — same agent-only model as AWS.

**Preflight for GCP additionally checks:** Terraform >= 1.7, `gcloud` CLI
presence, active `gcloud auth login` session, Application Default
Credentials (`gcloud auth application-default login` — Terraform's
`google` provider needs these separately from the CLI's own login), and
that the given project id is describable/reachable by the active account.

Remote deploy uses `gcloud compute ssh --tunnel-through-iap` (no SSM-style
agent needed — GCP's IAP firewall rule, already opened by the network
module, is enough). Artifacts ship to GCS via `gcloud storage cp`.

### Azure

Provisions via Terraform: a VM, VNet, Azure Postgres Flexible Server, a
Storage Account + container for storage, and Key Vault for runtime
secrets. Phase 1/2/3 scope — single-node only, no HA/multi-node root yet.

The wizard additionally asks for:

- **Azure subscription id** — no account-wide default the way AWS CLI has
  a default profile; looped until non-empty (`az account show --query id
  -o tsv` if you need to look it up), same rationale as GCP's project id
  prompt.
- **Region** — a dedicated popular-region menu (`westeurope`,
  `northeurope`, `uksouth`, `swedencentral`, `eastus`, `eastus2`,
  `centralus`, `westus2`, or "Other"). Unlike AWS/GCP's small region
  namespaces, Azure has 60+ physical regions, so a free-typed "Other"
  answer is **validated** against a live `az account list-locations` call
  (with a built-in offline snapshot fallback if `az` isn't reachable yet) —
  a typo like `eastus-2` is caught immediately instead of surfacing later
  as an opaque Terraform/ARM error.
- **Application Gateway v2 (opt-in)** — an Application Gateway + TLS
  certificate for your domain. Declining (the default) means plain HTTP
  directly on the instance's public IP. If enabled, the certificate can
  come from three sources: an existing certificate already imported into
  this deployment's Key Vault, a freshly-issued Let's Encrypt certificate
  via ACME DNS-01 (only offered when Azure DNS is managing the zone — it
  needs to create the challenge TXT record), or a manually-imported PFX
  you provide yourself.
- **Azure DNS automation** — mirrors GCP's Cloud DNS automation, gated the
  same way (only runs if you opted into the Application Gateway).

**Preflight for Azure additionally checks:** Terraform >= 1.7, Azure CLI
presence, and an active session — either `az login` (interactive user) or
a Service Principal via `ARM_SUBSCRIPTION_ID` / `ARM_TENANT_ID` /
`ARM_CLIENT_ID` / `ARM_CLIENT_SECRET` environment variables (Terraform's
`azurerm` provider prefers the Service Principal env vars when present,
otherwise falls back to `az`'s own CLI session).

**Global name conflicts.** Azure requires globally unique names for Key
Vault, Storage Account and PostgreSQL Flexible Server. With Application
Gateway enabled, the targeted plan checks the vault name before TLS setup.
The full plan checks each of the three resources scheduled for creation.

For each occupied name, `cc up` checks a second name derived from the
subscription and deployment. It combines all substitutions into one new
plan and shows the selected names before confirmation. The wizard preserves
names tracked by Terraform and stops if the final plan would replace any
of these resources.

If a name becomes unavailable during apply, keep the Terraform state, run
`./deploy/cc up` again and select **Continue from where it left off**.
The wizard rechecks names for resources that still need to be created.

Remote deploy uses `az vm run-command invoke` (synchronous, single call —
no async send/poll like AWS SSM, no SSH tunnel like GCP). Artifacts ship
to Blob Storage via `az storage blob upload`. Secrets live in **one shared
Key Vault per deployment** rather than a flat Secrets Manager/Secret
Manager namespace.

---

## Wizard steps in detail

Every `cc up` run walks through these steps in order (skipped/auto-resolved
steps are noted). Progress is saved after each one, so a resumed run picks
up exactly where it left off.

1. **Consent** — shows what the wizard will do and confirms before
   anything is created.
2. **Target** — pick Local / AWS / Azure / GCP.
3. **Size** — expected scale (Small ≤10 users, Medium ≤100, Large ≤1000 —
   see [Sizing](#sizing)). Skipped for Local (always small/single-node).
4. **Region** — cloud targets only, skipped for Local. Provider-specific
   menu (see each target's section above) plus any provider-specific
   follow-ups (GCP project id + zone, Azure subscription id, AWS admin SSH
   CIDR auto-resolution).
5. **Portainer (AWS/GCP only)** — opt-in Portainer agent.
6. **DNS/TLS decision (cloud only)** — ALB+ACM (AWS), HTTPS Load Balancer
   (GCP), or Application Gateway (Azure); plus DNS zone automation if a
   managed zone matching your domain is found.
7. **Deployment params** — deployment name, public domain (mandatory for
   cloud targets; optional for Local, see
   [Webhook tunnels](#webhook-tunnels-local-target-only)), owner admin
   email/password, Telnyx API key.
8. **Port-conflict resolution (Local only)** — only reached if a required
   port is already bound; see [Local target](#local-docker) above.
9. **Preflight** — every check appropriate to the target (see each
   target's section above for the extra cloud-specific checks). Any `fail`
   blocks continuing; `warn` lets you proceed.
10. **Telnyx bootstrap** creates or repairs the outbound voice profile,
    WebRTC voice app, SIP connection and Default Call Flow voice app. The
    wizard reuses a verified number. A first installation can order one
    here, before the application build starts.
11. **Provision infra** runs `docker compose up --build` locally. Cloud
    deployments run `terraform apply`, then build and ship the app image
    to the provisioned infrastructure.
12. **Summary** — prints the app URL, owner login, generated password (if
    auto-generated — also saved to `deploy/.cc-credentials.txt`, chmod
    600), inbound number, cloud resource identifiers, DNS instructions (if
    DNS isn't automated), and the day-2 command list.

---

## Sizing

Reached for every target except Local (which is always Small/single-node):

| Size | Users | Default nodes | Notes |
|---|---|---|---|
| **Small** | up to 10 | 1 | demo / POC / small team |
| **Medium** | up to 100 | 1 | production, single site |
| **Large** | up to 1000 | 3 (AWS only) | production, HA required |

Large/HA multi-node is **currently AWS-only**. Picking Large on GCP or
Azure still deploys single-node (with a warning) — those providers don't
have a multi-node Terraform root yet.

---

## Non-interactive mode (CI, demos, re-install)

```bash
cat > deploy/cc.answers.json << 'JSON'
{
  "target": "local",
  "deploymentName": "cc-ci",
  "domain": "",
  "ownerEmail": "ci@example.com",
  "ownerPassword": "auto",
  "telnyxApiKey": "KEY..."
}
JSON
./deploy/cc up --non-interactive --config deploy/cc.answers.json
```

Answers are matched by keyword against each prompt's text (not by call
order), so it stays robust across step reordering. Any prompt not covered
by the answers file falls back to the step's own default, or throws with a
clear error naming the missing key — an unattended run never silently
guesses on something that matters (notably: `applyTerraform` must be
explicitly `true` for an AWS terraform apply to proceed, and `buyNumber`
must be explicitly `true` for a phone number purchase — both default to
`false`/deny so a scripted run never creates billable resources without
opting in).

Secrets (`ownerPassword`, `telnyxApiKey`) come from the answers file. Keep
it out of git — `.gitignore` already excludes `deploy/cc.answers.json`.
Leave `ownerPassword` empty (or `"auto"`) to auto-generate one. See
`deploy/cc.answers.json.example` for the minimal template.

---

## Webhook tunnels (Local target only)

Voice flows on a laptop can't receive inbound Telnyx webhooks without a
public HTTPS URL. How this is handled depends on what you enter at the
"Public domain" prompt during `./deploy/cc up`:

- **You give a domain or your own tunnel URL** (e.g. `cc.example.com`, a
  full URL like `https://api.example.com`, or your own already-running
  `cloudflared`/ngrok/etc. tunnel URL) — the wizard uses it as-is for the
  app URL and the Telnyx webhook. Both `https://host` and a bare `host`
  are accepted; the wizard normalizes it, so pasting a full URL never
  produces a doubled `https://https://...`.
- **You leave it blank (press Enter)** — the wizard **automatically starts
  a [cloudflared quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)**
  pointed at `localhost:3000`. No manual `cloudflared tunnel --url ...`
  step needed. The wizard:
  - starts the tunnel **before** building/starting containers (the tunnel
    URL is baked into the Next.js client bundle at build time, so it must
    exist first),
  - waits for cloudflared to report its `https://*.trycloudflare.com` URL,
  - uses that URL for the app's `.env`, the health check, and the Telnyx
    webhook registration,
  - prints the URL (and the tunnel's PID) in the final summary,
  - leaves the tunnel process running after the wizard exits (detached),
  - on a `./deploy/cc up` resume, reuses the still-running tunnel from the
    prior run instead of starting a new one (quick tunnels get a
    brand-new random hostname every time, so a redundant tunnel would mean
    needlessly re-registering the webhook),
  - is cleaned up automatically by `./deploy/cc destroy`.

  Because `cloudflared` becomes required (not just a nice-to-have) once you
  choose this path, `./deploy/cc up`'s preflight check will hard-fail if
  it's missing:

  ```bash
  brew install cloudflared    # macOS
  # or: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
  ```

> **Heads up:** WebSocket streaming (port 3001) is separate from the HTTP
> port. A single quick tunnel only proxies **one** port — there's no way to
> forward both 3000 and 3001 through one quick tunnel. The default seeded
> call flow (answer → speak → hangup) never uses streaming, so the
> auto-tunnel covers it out of the box. If you build a flow that adds
> streaming/AI nodes, you'll need a real domain or a named (authenticated)
> Cloudflare tunnel with an ingress config instead.

Cloud targets handle TLS via their own load balancer / reverse proxy setup
(see each target's section above) — no tunnel needed at all.

---

## Persistent state (`.cc-state.json`)

`deploy/.cc-state.json` (gitignored) records every wizard answer and
per-step completion status — target, region, deployment name, cloud
resource identifiers, Telnyx resource ids, DNS/TLS decisions. It's what
lets:

- `cc up` resume an interrupted run without re-asking already-answered
  questions,
- `cc status` / `cc logs` / `cc update` / `cc telnyx` / `cc destroy` all
  operate on "the deployment I already have" without re-asking target,
  region, or deployment name.

**Secrets are deliberately never written here** — only non-sensitive
identifiers (deployment name, region, resource IDs, URLs). Passwords and
API keys are threaded through in-memory only, or stored in the target's
own secret store (`docker/production/.env` for Local, Secrets Manager /
Secret Manager / Key Vault for cloud targets).

---

## File layout

```
deploy/
├── cc                          # POSIX shim: installs CLI deps on first run, then exec node
├── README.md                   # this file
├── .cc-state.json              # wizard state (gitignored, persists target/region/IDs)
├── .cc-credentials.txt         # auto-generated owner password, if any (gitignored, chmod 600)
├── .cc-backups/                # timestamped backups written by `cc clean` (gitignored)
├── cc.answers.json.example     # sample answers file for --non-interactive mode
├── cc.answers.json             # your own answers file, if you made one (gitignored)
├── cli/
│   ├── cc.mjs                  # command router (up/doctor/status/logs/update/telnyx/destroy/clean)
│   ├── package.json            # isolated dependency tree (@inquirer/prompts, chalk, acme-client, node-forge, pg)
│   ├── lib/                    # wizard steps, per-provider cloud orchestration, ui/state/envgen/preflight
│   │   ├── wizard.mjs                    # step definitions + per-target wizard tails + summaries
│   │   ├── state.mjs                     # .cc-state.json shape, load/save, resume detection
│   │   ├── preflight.mjs                 # target-agnostic preflight check registry
│   │   ├── aws-cloud.mjs / gcp-cloud.mjs / azure-cloud.mjs   # per-provider Terraform + deploy orchestration
│   │   ├── azure-regions.mjs             # Azure region menu + live/offline validation
│   │   ├── terraform.mjs                 # thin Terraform CLI wrapper (init/plan/apply/destroy/state)
│   │   ├── cloud-deploy.mjs              # shared image build/package/artifact-upload logic
│   │   ├── telnyx-bootstrap-orchestrator.mjs   # idempotent Telnyx resource upserts
│   │   └── clean.mjs                     # `cc clean`'s backup-then-remove logic
│   └── test/                   # node --test suites (500+ tests across every module above)
└── terraform/
    ├── aws/{single-node,multi-node}/     # AWS Terraform roots
    ├── gcp/single-node/                  # GCP Terraform root
    ├── azure/single-node/                # Azure Terraform root
    ├── modules/                          # cc-network-*, cc-compute-*, cc-database-*, cc-storage-*, cc-secrets-* per provider
    └── aws-required-policy.json          # reference IAM policy for the AWS preflight check
```

---

## Troubleshooting

### Agent WebRTC connection: parking and webhooks

For a connection created by hand, enable `outbound.call_parking_enabled` and
set its `webhook_event_url` to `https://YOUR-CC-HOST/api/voice/webhook` with
`webhook_api_version: "2"`. The Call Control application's webhook alone is not
sufficient: agent-leg events arrive through the credential connection. Without
parking, the connection and Contact Center can both dial the PSTN destination.
The Telnyx bootstrap step now repairs parking and the configured webhook when
reusing a connection, as well as setting them on creation. Inspect these fields
with `GET /v2/credential_connections/{id}` after configuring the connection.
See [voice connection requirements](../README.md#voice-connection-requirements)
for service-number routing and the first-login device choice.

- **`./deploy/cc doctor` first.** It's read-only and reports exactly which
  check is failing, with a hint for how to fix it.
- **AWS `terraform apply` failed partway through (e.g. EIP quota
  exceeded).** Just run `./deploy/cc destroy` — it operates directly on
  whatever Terraform state exists, partial or complete, and is always safe
  to re-run.
- **GCP `cc destroy` fails on Cloud SQL database/user or the Service
  Networking Connection ("still in use" / "N objects depend on it" /
  "Producer services ... are still using this connection").** This was a
  real, now-fixed class of bug: GCP's Terraform provider models the
  Cloud SQL database and user as separate resources with their own
  explicit-delete API call, and the VPC Service Networking Connection has
  a documented backend race condition on teardown. Both are fixed at the
  source (`deletion_policy = "ABANDON"` on the affected resources) *and*
  the CLI proactively reconciles Terraform state before every GCP destroy
  so even a deployment created before the fix landed tears down cleanly.
  If you still hit a destroy failure, just re-run `cc destroy` — GCP
  `terraform destroy` is safe against a partial state.
- **Lost or corrupted `.cc-state.json` but infrastructure might still be
  live.** Don't manually delete Terraform state files. Run `./deploy/cc
  clean` — it backs up everything (including any `terraform.tfstate` that
  still tracks live resources) before removing it, and warns loudly if a
  live state file is about to be touched.
- **Azure deploy succeeds, calls ring the agent, but the Interactions
  card / Interaction Details never update ("No interactions" /
  "Waiting for a call...").** This was a real, now-fixed bug: Azure
  Application Gateway v2 buffers the *entire* backend HTTP response
  before forwarding anything to the client, which is fatal for the SSE
  endpoints (`/api/user/status-stream`,
  `/api/contact-center/agent/stream`,
  `/api/contact-center/monitor/stream`) — a never-ending stream never
  "completes", so the browser never receives a byte through the
  gateway (WebRTC calls still ring fine because that traffic goes
  directly through the Telnyx SDK, bypassing the gateway entirely).
  Fixed at the source: `azurerm_application_gateway.app` now sets
  `global { response_buffering_enabled = false }`, so every new Azure
  deploy gets working SSE out of the box. If you're diagnosing this on
  an *older* deployment created before the fix landed, you can apply
  it live without a redeploy:
  `az network application-gateway update --name <gw-name> --resource-group <rg-name> --set globalConfiguration.enableResponseBuffering=false`
  (safe, instantly reversible by setting it back to `true`). See
  https://learn.microsoft.com/en-us/azure/application-gateway/use-server-sent-events.
- **Need to see what changed since a deployment was created?** `cc status`
  is always safe to run and never mutates anything.
