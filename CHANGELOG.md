# Changelog

Official versions follow [Semantic Versioning](https://semver.org/). These notes
are also available inside the application through **About Contact Center → Release notes**.

## [2.1.1] - 2026-12-15

**Agent availability and call history**

### Fixed

- **Background call routing.** Agents waiting for calls in a hidden browser tab could briefly appear Offline and miss call offers. The desktop now schedules heartbeats in a worker, renews presence when the tab becomes visible or reconnects, and allows 90 seconds between WebRTC heartbeats.
- **Inbound call history.** Agent Desktop uses the AI call identifier supplied with the interaction and only requests call events when the signed-in user has permission to read interaction history. This prevents unnecessary 403 responses and security warnings.

## [2.1.0] - 2026-12-15

**Home and personal dashboards**

### Added

- **Home.** Click the Contact Center logo from any workspace to see channel status, including video and WebRTC voice and video in web widgets. Open an announcement or release note in the side panel.
- **Announcements.** Administrators with system settings access can draft, publish, pin and unpublish messages on Home.
- **Personal dashboards.** Customize My Performance in Agent Desktop, the Supervisor Monitoring dashboard and the Admin System dashboard independently. Each workspace offers cards for the data you can access.
- **Dashboard settings.** Browse all cards in one scrollable gallery or filter by category. Selected cards have a check mark. Reorder cards, adjust their width and choose from the available chart types.
- **Dashboard tabs.** Use Tab config to add, name, reorder or remove tabs. At least one tab must remain. Switch between Settings and Preview before saving your layout.

### Changed

- **Supervisor navigation.** Workspace titles and actions now share a consistent header. Open dashboard settings from the upper-right corner of each dashboard.
- **Password policies.** The minimum allowed length and the default are now eight characters for accounts with or without MFA. Each policy can still require longer passwords. Invitation links use the applicable policy.
- **MCP setup.** Updated client examples in Help and release notes.

### Fixed

- Aligned the Planning Unit selector and Refresh button in My Workforce.
- Preserved unsaved edits when the same record refreshes and reset form drafts when switching records. Cancelled superseded loading tasks and corrected state updates in Agent Desktop.
- Reused the signed-in user's session profile in the sidebar and resolved outstanding ESLint errors and warnings across the codebase.

## [2.0.1] - 2026-12-15

**Account activation security**

### Fixed

- **Temporary credentials.** Contact Center now uses a salted PBKDF2 verifier for activation codes and temporary passwords. The password setup screen checks for reuse without computing a fast digest of the new password.

### Upgrade notes

Previously issued, unexpired credentials remain valid and upgrade on successful verification. If you already entered your temporary credential before the upgrade, restart activation with the same credential. Existing account passwords and enrolled MFA methods are unchanged.

## [2.0.0] - 2026-12-14

**Identity, Security and Account Management**

Contact Center introduces configurable authentication, flexible account onboarding, centralized approval notifications and native Telnyx email delivery. Organizations can manage user access with or without email infrastructure.

### Added

- **Multi-factor authentication.** Configure authenticator applications using QR-code enrollment and time-based one-time passwords (TOTP). Enable WhatsApp, SMS and voice verification through Telnyx Verify.
- **Automatic Verify configuration.** Create and reuse a Telnyx Verify Profile directly from Contact Center. Configure available verification channels and permitted destination countries.
- **Email verification codes.** Enable email-based authentication for eligible agent accounts with verified email addresses and a configured notification sender.
- **Security & Authentication.** Manage registration, activation, sign-in, password policies, account recovery and authentication methods from a dedicated administration panel.
- **Configurable user registration.** Choose between administrator-only account creation, registration requiring approval and automatic registration with verification.
- **Registration verification.** Verify email addresses using a one-time code or activation link. Verify mobile numbers through configured Telnyx Verify channels. Phone-only registration requires administrator approval.
- **Offline account activation.** Administrators can issue temporary passwords or activation codes for users without access to email. Users must establish a new password before completing activation.
- **Account recovery.** Configure email and phone-based recovery, recovery codes and administrator-assisted credential replacement.
- **Password policies.** Configure minimum password length, complexity, password history and credential expiration periods for activation.
- **Notification Center.** Access pending administrative tasks from the toolbar notification bell. Review actionable, unread and completed notifications using search, filters, priorities and direct links to related accounts.
- **Registration approvals.** Review verified registration requests, configure user permissions and complete account activation directly from the Users workspace.
- **Telnyx Email notifications.** Send invitations, activation messages, password resets and verification codes using native Telnyx Email delivery. Notification templates inherit the organization's logo and configured colors.
- **Sending-only email domains.** Configure domains for outbound notifications or full email communication. Use a verified custom sender without connecting an inbound queue mailbox.
- **MCP automatic client registration.** Connect Claude, Codex, ChatGPT and compatible MCP applications using the server URL and OAuth dynamic client registration.

### Changed

- **Users administration.** Manage existing users and pending registrations in a unified table with account status indicators and consistent name, role and account-state filters.
- **Google authentication.** Configure Google sign-in and new account registration independently, subject to the selected registration policy.
- **Authentication experience.** Enter verification codes using six individual fields with automatic focus advancement.
- **WebRTC sign-in.** Automatically select the user's personal WebRTC phone and open the application when it is the only available phone. Manual selection remains available for multiple phones and occupied sessions.
- **Mobile number validation.** Prevent duplicate mobile number assignments during registration and verification. Provide international number format guidance when required.
- **Security settings layout.** Organize authentication settings into vertically arranged configuration sections consistent with other administration panels.
- **Registration approvals.** Authorized administrators can approve registration requests using their authenticated session without an additional identity verification prompt.

### Fixed

- Allowed signed-out users to open password setup links received through invitations.
- Prevented conflicting mobile number registrations and duplicate pending claims.
- Corrected authentication dialog behavior during registration approval.
- Improved account activation status visibility and notification task navigation.

### Breaking changes

- **Mailgun delivery has been removed.** Existing installations using Mailgun must configure Telnyx Email before continuing to send account notifications.
- **MCP client configuration has changed.** Review integrations that previously depended on static client environment variables and migrate them to the supported OAuth registration flow.

### Upgrade notes

Review **System Settings → Security & Authentication** before enabling self-registration. Configure a verified Telnyx Email sender or supported phone verification channels according to your onboarding requirements.

For email delivery, configure `TELNYX_EMAIL_API_KEY` or use the existing `TELNYX_API_KEY`. Review `CC_MAIL_DOMAIN` and the selected notification sender. Remove obsolete Mailgun configuration after validating delivery.

Confirm administrator access and account recovery options before enforcing multi-factor authentication.

## [1.16.1] - 2026-12-10

**Automation and Deployment Reliability**

This maintenance release improves workflow editing, cloud deployment validation and the reliability of large application image transfers.

### Changed

- **Automation editors.** Standardized Exit navigation across automation editing workspaces.
- **Copilot templates.** Introduced a searchable template selection panel for easier discovery of available examples.
- **Workflow previews.** Improved consistency between AI-generated proposals and the workflow editor.
- **Deployment progress.** Display Docker image export and checksum calculation progress separately.
- **Cloud resource validation.** Check resource name availability and identify conflicts before provisioning cloud infrastructure.

### Fixed

- Corrected workflow pagination and preserved existing author metadata during editing.
- Improved large Docker image packaging and checksum processing.
- Prevented local deployment credentials, backups and generated packages from entering Docker build contexts.
- Improved recovery guidance when cloud resource names are already in use.

### Upgrade notes

Existing deployments retain their tracked cloud resources. Review reported naming conflicts before resuming interrupted installations.

## [1.16.0] - 2026-12-08

**AI Assistant Monitoring and Workflow Copilot**

Supervisors can follow conversations handled directly by Telnyx AI Assistants, while administrators can design Agent Assist workflows through conversational AI.

### Added

- **Live AI Assistant Monitoring.** Monitor standalone Telnyx AI Assistant calls directly from the Supervisor workspace, independently of Contact Center queues.
- **Live conversation view.** Follow incoming transcript updates, inspect conversation events and review tool execution activity.
- **AI Assistant statistics.** Track conversation duration, observed messages, event counts, data gaps and measured tool execution times.
- **Live Supervisor Copilot.** Generate conversation summaries, analyze sentiment, identify unresolved commitments and ask private questions about an ongoing AI Assistant conversation.
- **Conversation WebSocket integration.** Configure managed real-time conversation event delivery for individual AI Assistants.
- **AI Workflow Builder.** Create and refine Agent Assist workflows through natural-language requests. Review generated stages, information requirements, validation rules and escalation logic before applying changes.
- **Workflow templates.** Start from 25 editable examples across IT support, customer care, sales, bookings and workflow editing.
- **Workflow proposal validation.** Identify missing configuration, validate field mappings and review required MCP tool assignments before saving a generated workflow.

### Changed

- **AI Copilot settings.** Configure an independent AI model for workflow generation.
- **Workflow editing.** Save generated changes as drafts or create copies of active and linked workflows.
- **Application reinstallation.** Preserve existing PostgreSQL and administrator bootstrap credentials for matching deployments.
- **Phone number reuse.** Reuse existing Telnyx phone numbers during installation and recover interrupted number orders.

### Fixed

- Resolved SIP subdomain collisions during Default Call Flow configuration.
- Corrected route selection in Call Generator and workflow transfers.
- Improved isolation and validation of AI Assistant monitoring data.
- Hardened video worker initialization and updated vulnerable dependencies.

### Upgrade notes

Configure Conversation WebSocket delivery for the AI Assistants you want to monitor. Update the event receiver and Contact Center application together.

Review AI Workflow Builder model settings and validate generated workflows before activating them.

## [1.15.0] - 2026-12-06

**AI-assisted form and flow design**

Form and flow editors now share a right-side Copilot panel. Choose a group, select an editable example and refine the draft through conversation.

### Added

- **Agent Assist.** Enable adaptive field extraction and grouped guidance for selected workflows.
- **Flow Builder Copilot.** Create, edit or review Call, App and Process Flows using 25 localized examples per flow type. Preview the proposed diagram, apply it to the draft or discard it. Undo remains available while the applied version is current.
- **Configuration checks.** Green checks identify nodes with no outstanding settings. Select an amber item on a node or in the validator to choose a queue, recording, published form or field mapping. Blocking issues must be resolved before saving.

### Changed

- **Form Builder Copilot.** Generate a multi-page form, adjust a layout or change a selected field. Validated edits update the draft and can be undone while current. The panel offers 25 localized requests in five groups.
- **AI settings.** Inspect effective prompts and test draft guidance in a side panel. The operation catalog now includes AI Flow Builder, bringing the total to 19 configurable operations.

### Upgrade notes

Check the models and provider credentials inherited by AI Form Builder and AI Flow Builder. Review instance-specific resources before saving. An incoming call needs a Call Flow. Applying a proposal leaves publication and execution under the editor's control.

## [1.14.0] - 2026-12-04

**Process Automation, AI Copilot and MCP**

Teams can route human tasks, use AI Copilot in their own workspaces and connect external MCP clients with their Contact Center permissions.

### Added

- **Process Automation and Tasks.** Publish versioned processes with human forms, field mappings, external waits and deadlines. Assign work by queue, skill and capacity. Supervisors can inspect the current stage, assignee and remaining time.
- **Agent Copilot.** Ask which calls you answered, which offers timed out and when your next shift begins. Personal results use the signed-in account and show your own handling time on transferred calls.
- **Administrator Copilot.** Inspect configuration, consult Help and review tool calls. Compare current and proposed values before approving supported changes. Use a separate image model for illustrations or render diagrams from saved flows.
- **Contact Center MCP server.** Connect clients such as Claude Desktop, Claude Code, Codex and ChatGPT through `/api/mcp`. Users can choose OAuth scopes and revoke access. Tool availability follows current permissions. Existing connections to remote MCP servers remain available.
- **Supervisor Copilot.** Compare queues, investigate failed offers and review active or closed interactions. Inspect sentiment, routing and SLA evidence. Explore a customer’s history over 7 or 30 days. Download a Word report or PowerPoint briefing from the same report results.

### Changed

- **Workforce calendar.** Published shifts now appear on the agent dashboard and in an interactive calendar with daily activity timelines and shift details.
- **AI Reporting.** A 23rd dataset tracks linked AI-to-human queue entries. It separates confirmed human responses, abandonment and cases where the available evidence cannot establish an outcome.

### Fixed

- Improved keyboard focus visibility on workspace tiles and reduced unnecessary headset notifications.

### Upgrade notes

Enable the Task channel for the relevant queues and users and set capacity before assigning human work. Verify the public HTTPS origin, OAuth callbacks and tool permissions before allowing external MCP clients.

## [1.13.0] - 2026-11-26

**Workforce, AI Reporting and Customer Journey**

Supervisors can plan staffing, compare operational results and review a customer’s previous contacts. Agents can check published schedules and request changes.

### Added

- **Workforce Management.** Group queues and channels into workloads, import traffic history, compare forecasts and generate schedules for named agents. Inspect breaks and staffing gaps before publishing. Track intraday demand, adherence, conformance and fairness.
- **My Workforce.** Agents can view published activities, download a calendar, submit availability and time-off requests, bid for shifts and propose trades. Both agents must consent before a manager can approve an exchange.
- **AI Reporting.** Ask a question or configure a report using 22 datasets, 64 built-in templates and 24 visualization types. Compare periods, inspect the numbers, save or share definitions and schedule background runs. Export results to CSV, Excel or PDF. Coverage includes queue SLA, agent handling, workforce, quality and outbound activity.
- **Customer Journey.** Review previous contacts across channels and an AI summary in Agent Desktop and Supervisor Analytics. Agents can also open the journey on mobile.

### Changed

- **Agent Assist and speech.** Configure intent and sentiment analysis for completed turns. Search providers and voices by language, filter unavailable voices and preview supported real-time voices.
- **Assistant transfers.** Configure the SIP region, transport and media encryption. Review additional conversation insights after a chat handoff.

### Fixed

- Restored transcript links, limited handoff photos to the relevant conversation and improved the display of Vision messages. Fixed bidirectional translation and speech-recognition language selection. Translations are retained and assistant recordings are available again.

### Upgrade notes

Back up PostgreSQL and verify schema initialization and background jobs for Workforce and AI Reporting. Review planning-unit access, report sharing and export grants. Only published operational schedules appear to agents. A forecast can leave demand uncovered.

## [1.12.0] - 2026-11-07

**Voice, devices and AI handoffs**

Agents can take over their own WebRTC session. Calls can carry context from an AI assistant to a human agent, and supervisors can inspect how the system chose a destination.

### Added

- **Voice sessions.** Take over your own WebRTC session on another device. Supervisors who sign in without voice can continue working without activating a phone.
- **AI Decision routing.** Restrict routing to selected queues and skills, choose a fallback queue and inspect decision scores and the model response in the flow monitor. Pass collected context to Agent Assist before a transfer.
- **Widgets and conferencing.** Supply fresh context for each widget channel, share images during WebRTC sessions and use a mobile agent's screen broadcast as a Vision source. Conference participants can follow live captions for the assistant's speech.

### Changed

- **Phones and headsets.** Desktop provisioning checks server inventory and station ownership. Updated phone and headset artwork covers the expanded hardware catalog.
- **Avatar voice.** Telnyx avatars now use WebRTC. The Telnyx WebRTC SDK moves to 2.28.2.

### Fixed

- Synchronized hold state between deskphones and desktop controls, preserved legacy phone configuration and kept the choice to continue without voice within the current sign-in session.
- Kept embedded widgets on the visible page, restricted assistant invitations to the controlling device and corrected avatar startup delays and unnecessary playback prompts.

### Upgrade notes

Check station assignments and server inventory before provisioning phones. Review the allowed destinations and fallback queue before enabling AI Decision routing.

## [1.11.0] - 2026-10-21

This release adds integrated deskphone control, internal extensions, queue-based
outbound calling and an Electron desktop preview, with improved headset integration
and device onboarding.

### Added

- **Internal extensions and station selection.** Assign extensions from number
  pools to users, queues and deskphones. Select a voice device at sign-in, switch
  phones during a session and resolve manually entered extensions before dialing.
- **Queue-based outbound caller ID.** Select **My number** or an authorized queue
  when placing calls. Queue caller IDs are selected from available Telnyx numbers,
  and outbound queue calls appear in live statistics and historical reports.
- **Deskphone CTI.** Control answering, hangup, hold/resume, mute, DTMF and blind or
  consultation transfers from the mini and floating phone. Direct outbound dialing
  originates from the handset without an incoming callback.
- **Electron desktop preview.** Run Contact Center with an embedded local CTI
  bridge, local phone discovery and guided configuration. Settings supports
  multiple Contact Center environments, a default environment and first-run URL
  setup.
- **Automatic Google sign-in return.** Authenticate in the system browser and
  return automatically to Electron’s phone picker, without entering a confirmation
  code. Includes cancellation, timeout handling and a branded browser handoff page.
- **Guided phone provisioning.** Discover compatible phones, try documented factory
  credentials, request credentials when needed and apply the managed administrator
  password. Show configuration progress and verify activation on the device.

### Changed

- Refresh phone provisioning with updated artwork, consistent vendor badges,
  separate Extension and DID columns, editable line labels and an always-visible
  Save phone footer.
- Improve headset audio and call-control selection across Jabra, Poly and
  EPOS/Sennheiser, including Electron HID access.
- Add macOS Apple Silicon/Intel and Windows x64 packaging, checksums and
  distribution guidance.

### Fixed

- Restore system-default microphone and speaker when the selected audio device
  disconnects.
- Select the matching available headset controller after accepting a newly detected
  audio device; prevent duplicate HID-open errors.
- Suppress repeated device-discovery prompts during calls and transient headset
  reconnects.
- Fix Electron sign-in navigation, startup loading and phone-setup progress
  visibility.
- Improve phone registration recovery, call-state synchronization and transfer
  lifecycle handling.

### Upgrade notes

- Upgrade the Contact Center backend together with the desktop client.
- Configure `TELNYX_PHONE_ADMIN_PASSWORD` before provisioning phones. Existing
  custom line labels and assigned extensions are preserved.

### Known limitations

- Desktop remains a preview. Physical CTI validation covers Polycom VVX 300,
  AudioCodes 420HD/440HD and Yealink T22P with the documented firmware versions.
- The desktop bridge must remain running for local CTI; AudioCodes SIP connectivity
  also depends on it. Legacy Yealink T22P provisioning and remote control retain
  firmware-specific restrictions.
- Windows installers and Intel Mac packages were built, but native acceptance was
  performed on Apple Silicon macOS. Desktop packages are not publisher-signed or
  notarized.

## [1.10.0] - 2026-10-19

This release expands AI participation in customer conversations, adds multilingual
interfaces and reusable routing schedules, and improves mobile device management,
assistant configuration and deployment reliability.

### Added

- **Video AI with Vision.** Start a customer session with an AI assistant or invite
  one into an existing video conversation. Transfer to a human in the same room,
  with configurable AI participation after handoff. Vision supports uploaded images
  and authorized camera or screen-sharing sources, with consent controls and manual
  or automatic source selection.
- **Images in widget AI chat.** Customers can attach supported images when enabled
  in the published widget configuration. Attachments remain available through
  conversation reloads, transcripts and human handoff. Assistant tool and model
  capability checks provide clearer configuration errors.
- **AI participation in live voice calls.** Agents can invite an allowed AI assistant
  into an ongoing customer call and remove it without ending the human conversation.
  AI speech appears as a distinct participant in the live transcript. Participation
  is controlled through the Agent Assist call-flow configuration and requires
  compatible Skip Turn behavior.
- **Telnyx avatars and custom avatar management.** Native Telnyx avatars join the
  existing provider choices. A shared library supports stock and custom avatars,
  image upload, previews, naming and background configuration.
- **Eight interface languages.** Choose English, German, Dutch, Spanish, French,
  European Portuguese, Italian or Polish in the user profile. Localized interface
  text and date/number formatting remain independent of conversation and
  transcription language.
- **Schedules and exception calendars.** Manage reusable business hours, split and
  overnight shifts, time zones, holidays and exceptional opening hours. The
  Schedules call-flow node supports published revisions, TRUE/FALSE routing and
  explicit error handling. Calendar imports and a schedule tester help validate
  routing before use.
- **Android companion integration and mobile onboarding.** Backend support covers
  Android voice device registration, routing and push delivery. Profile setup QR
  codes and invitation links simplify companion-app configuration. Ordinary Android
  alerts support Firebase Cloud Messaging configuration.
- **Individual phone and tablet management.** Profile → Devices shows one Computer
  entry and separate phone/tablet installations. Revoke an installation and its
  associated access. Move calls between devices on the same platform, with a guided
  interface showing the source, destination and progress. Watch calling also
  supports eligible contacts from the device address book.

### Changed

- **Expanded AI Assistant configuration.** Richer controls cover provider-aware
  models and fallbacks, custom compatible endpoints, transcription, voice behavior,
  recording, tools, integrations and visual workflows. Find setting and Review
  changes improve navigation. Saves verify returned Telnyx configuration and
  preserve drafts when verification detects a mismatch.
- **Centralized application AI model selection.** AI Copilot provides a platform
  default, operation overrides and an option to apply inheritance across operations
  and reply-suggestion channels. Test AI Agent independently selects workflow
  analysis and simulated-customer models.
- **More reliable AI workflow testing.** Chat analysis processes messages sequentially
  without losing results when a reply arrives. Correction handling preserves
  confirmed values until a correction is accepted. Voice testing uses authenticated
  conversation WebSockets with clearer turn handling.
- **Integrated Video AI deployment.** The standard application launcher starts Video
  AI within the Contact Center deployment; a separate Video AI container is no
  longer required. The production image includes browser and media dependencies.
  Deployment guidance covers sandbox permissions, persistent recordings, shutdown
  behavior and multi-host requirements.
- **Updated Help and deployment documentation for new features.** Added and expanded
  guidance for AI Assistants, Copilot, Video AI/Vision, schedules, mobile devices,
  workflow/MCP and co-browsing. Navigation and contextual F1 help now cover the new
  screens and controls, with automated checks for missing coverage and broken links.
- **Updated dependencies and tooling.** Includes Next.js 16.4.0 and media, interface
  and infrastructure library updates. Babel tooling stays on the compatible 7.x
  line to retain the Node.js runtime floor already required by 1.9.0 dependencies.

### Fixed

- Preserve saved workflow primary and fallback models during upgrade, including
  choices matching old defaults. Existing installations without a platform default
  receive editable AI Copilot settings preserving historical operation models and
  legacy model environment overrides. Migration runs once and preserves unrelated
  settings and subsequent administrator choices.
- Prevent direct calls from ending prematurely when answer or bridge events omit
  routing information or arrive more than once.
- Include the selected device's authorization when holding or resuming calls;
  improve stale-device cleanup, voice credential recovery and call parking repair.
- Recover orphaned call offers when provider termination events are missing.
- Prevent the main service number from being treated as an owner's personal
  direct-call number; prompt for an initial voice device before reporting readiness.
- Improve PostgreSQL connection recovery after failover and bound stalled operations.
- Fix assistant editor, supervisor interaction and consult-transfer errors.
- Improve Video AI startup, greeting playback, Vision readiness and image validation;
  add name filtering and a compact list for additional video assistants.
- Fix production builds affected by runtime logs and recordings entering build traces.
- Restrict custom avatar previews to bounded raster images and redact sensitive
  configuration from localization review output.

### Upgrade notes

- Use Node.js 22.12+; Node.js 24 LTS is recommended. Puppeteer in 1.9.0 already
  required 22.12; the earlier README incorrectly listed 22.3. This release removes
  the additional Babel 8 requirement introduced during development.
- Run the standard database initialization. Existing operation settings, workflow
  models and fallback models are retained. Historical operation defaults are
  migrated only when no new platform default is configured. Review them in AI
  Copilot and use Apply to all if you want operations to inherit a new default.
  New installations configure AI Copilot or `TELNYX_AI_DEFAULT_MODEL` explicitly.
- Migrations preserve the values present at upgrade time. They cannot reconstruct
  choices already cleared by an earlier unreleased development build.
- For Video AI, use the application launcher and documented container sandbox,
  recording volume and shutdown settings. Updating only the image is insufficient
  when an existing container lacks these options. Remove legacy external-worker
  overrides when adopting the integrated deployment.
- After changing widget image or Vision settings, publish the widget and start a
  new session so the updated configuration takes effect.
- Save existing call flows that will use AI voice participation to prepare their
  conversation observer configuration. Review observer destination conflicts when
  sharing an assistant between environments.
- Configure FCM credentials when enabling ordinary Android push alerts.

### Known limitations

- Vision requires compatible primary and fallback models. GPT Live does not support
  the buffered Vision path used by this integration.
- Multi-host Video AI requires additional private networking and shared recording
  storage; it remains disabled by default in the HA deployment wizard.
- Provider and integration validation is not complete for every configurator option.
  Outstanding cases include some FastRouter, custom endpoint authentication and
  external fallback scenarios. Preserving an external-provider model does not
  provision its credentials; OpenAI inference still requires appropriate provider
  authentication.
- Android behavior depends on a compatible companion-app version; backend validation
  does not establish complete physical-device acceptance.

## [1.9.0] - 2026-09-27

### Added

- Central Admin → Settings → AI Copilot workspace for fifteen AI operations,
  with default models, editable business guidance, protected technical rules,
  affected-screen descriptions and consolidated chat suggestion settings.
- On-demand AI instruction tester with synthetic editable examples, complete
  effective prompts, model selection, response validation, token usage and
  latency. Draft tests do not save settings or create real evaluations.
- Native iPhone AI Assistant session lifecycle with authenticated device ownership,
  shared voice capacity, idempotent completion and bounded recovery deadlines.
- Live browser WebRTC diagnostics with estimated MOS, jitter, round-trip time,
  packet loss and audio bitrate charts; region selection and quality indicators.
- Mobile supervisor reporting projections for historical interactions, recordings,
  transcriptions, quality evaluation and detailed analytics.

- Authenticated Watch audio sessions on the existing public streaming service,
  including AI conversations and outgoing PSTN/SIP calls from saved contacts and
  colleagues, bounded audio transport and shared voice/video occupancy protection.
- Mobile transfer directory queue statistics and supervisor queue-management data.


### Fixed

- Quality AI evaluation uses compatible model output handling and the existing
  text conversation for messaging interactions, with clearer provider failures.
- Synchronize open supervisor campaign assignments after remote mobile changes.
- Close the Calls On popover before diagnostics and keep region choices above
  the phone panel; exclude local build artifacts from Tailwind source scanning.
- Sanitize and bound Watch caller display names before sending outbound calls
  to Telnyx, including punctuation, non-ASCII input and empty-name fallbacks.

- Synchronize open supervisor queue assignments with activation changes from mobile.
- Resolve mobile voice caller names from contacts and preserve handoff schema roles
  during startup upgrades; handle empty voice endpoint responses safely.

- Keep the selected iPhone routable through an authenticated VoIP push
  registration when iOS suspends the app or its signaling socket disconnects.
  Separate socket, push and video deadlines; invalidate stale push eligibility
  on token/login revocation and show push standby in Calls On.
- Preserve push standby after missed or declined calls while retaining queue
  no-answer policy and invalid-destination recovery.

## [1.8.0] - 2026-09-24

### Added

- Companion iPhone support with independent authenticated sessions, mobile device
  registration, alert notifications and synchronized agent status, queue and
  campaign activation.
- Calls On device selection and repeatable target-initiated voice/video takeover
  between web and iPhone, preserving the customer connection and monitoring view.
  Media controls and wrap-up are restricted to the handling device.
- Native mobile video-room support with assignment-scoped screen-sharing
  capabilities, offer deadlines, background presence and supervisor controls.
- Mobile administration and bounded monitoring APIs for users, queues, teams,
  skills, statuses, wrap-up codes and numbers, including queue audio/TTS catalogs
  and Telnyx voice/messaging profiles.
- Supervisor active-interaction browsing, queue workload and dialer dashboard,
  Command Center and Live Calls support for the mobile workspace.
- Independent messaging drafts per authenticated session so agents can alternate
  replies between web and mobile without conflicting draft versions.
- Consented co-browsing with page sharing and assisted customer interaction.

### Fixed

- Manual outbound and supervisory calls no longer consume the messaging capacity
  gate. Concurrent voice/video occupancy remains protected, and incoming queue
  offers continue to enforce configured capacity.
- Preserve interaction visibility during repeated device takeovers and keep
  non-owner video controls disabled with device-specific explanations.
- Discard browser draft caches from previous login sessions instead of restoring
  their text into the current session's chat, SMS or WhatsApp draft.
- Return upstream Telnyx authentication failures as administration service errors
  instead of incorrectly expiring the user's mobile login.
- Serialize monitoring transaction queries for compatibility with PostgreSQL
  client concurrency requirements, and include all relevant queue workloads.
- Honor the selected environment file during environment generation and enforce
  the deployment CLI's supported Node.js version.

### Changed

- Updated UI and provider dependencies and expanded mobile API, device ownership,
  media, authorization and regression coverage.
- Pair this backend release with mobile 1.0.0 for the complete companion workflow.
  Deployment remains an explicit infrastructure operation.

## [1.7.1] - 2026-09-20

### Security

- Dependency updates closing 142 of the repository's 143 open advisories, six
  of them critical. Two were unauthenticated remote code execution in Next.js's
  Image Optimization API, affecting every 16.x before 16.3.3; this release ships
  16.3.5. The others were arbitrary code execution in protobufjs, path traversal
  in basic-ftp's `downloadToDir()`, a decompression denial of service in tar,
  and an email-normalisation flaw in next-auth. **Anyone self-hosting an earlier
  build should upgrade.** The one advisory left open has no published fix.
- EC2 instances created by the deployment wizard now require IMDSv2
  (`http_tokens = "required"`). IMDSv1 answers an unauthenticated GET, so any
  server-side request forgery that reached the metadata address could read the
  instance role's credentials; IMDSv2 needs a PUT for a token first, which a
  forged GET cannot make. This raises the bar rather than closing the class: a
  forgery that controls the request method and headers can still mint a token
  and query metadata.

### Fixed

- `cc up` could not generate `.env` for the Local target. A key added to
  `docker/production/sample.env` had no default in the wizard's environment
  generator, and its parity guard refuses to generate a file it cannot fill
  completely.
- The production build failed on every JSON file in `node_modules`. A workaround
  in `next.config.mjs`, written for a Turbopack rule schema Next 16.1 changed
  briefly, had become both unnecessary and the cause once Next accepted the
  original form again.
- Starting against a database created before the ACD Core cutover rolled the
  whole schema bootstrap back on every boot, leaving the portal without roles.
- The deployment CLI's own test suite left a public Cloudflare tunnel to
  localhost running after every run. It now refuses to start a real tunnel under
  the test runner.

### Changed

- Continuous integration builds the application, runs the linter and runs the
  deployment CLI's test suite. None of the three was covered before, which is
  how a broken build and a broken `cc up` both reached the main branch with
  every check green. The linter is advisory and does not block a merge.
- Dependabot updates arrive grouped: every open advisory as a single pull
  request, version updates as one weekly batch per dependency type, and major
  versions on their own so each is reviewed separately.

### Upgrade notes

- Application code is unchanged apart from the fixes above; the upgrade is a
  rebuild against the updated dependency tree. The Docker image must be rebuilt
  for the Next.js patch to take effect.
- The wizard requires Node.js 22 or newer, which every supported environment
  already runs. `deploy/README.md` previously said 20, which reached end of life
  on 2026-04-30.

## [1.7.0] - 2026-09-19

### Added

- Widget test page. **Widget Studio → Delivery → Test page** runs the published
  revision of the widget being edited on a stand-in customer page through the
  public loader script: the page fills the centre of the Studio and the side
  panel holds a JSON context published to the widget like
  `window.TelnyxWidget.setContext()` on a customer site (prefilled with sample
  `first_name`, `last_name`, `company`, `phone_number` and `email` values),
  **Reload widget** and **Open in a new tab**. The page reports a loader
  failure, or a widget its targeting or decision rules kept from mounting,
  instead of staying empty. It needs a signed-in user with the Web Widgets
  screen. The origin of Contact Center does not have to be on the widget's
  allowlist: the page asks for a 12-hour test grant bound to the widget and the
  origin (`POST /api/admin/widgets/[id]/test-grant`, `widgets:read`, audited as
  `widget.test.opened`), the loader forwards it to the bootstrap call
  (`data-test-grant`), and the sessions are stored under a `cc-test:` origin so
  test traffic is recognisable in the interaction attributes. Conversations
  and calls started there are real and reach the environment's queues.

- The stand-in customer page of the widget test page booted the portal's client
  providers, whose status stream (`/api/user/status-stream`) then held one of
  the browser's sockets for this origin for the life of the page. With the
  Studio, the page inside it and a second tab open, the remaining sockets ran
  out: the widget's own bootstrap never completed (the page reported that the
  loader did not mount it), the tab kept loading, and the whole application
  stalled until that tab was closed or its loading stopped. The page, like the
  embedded widget frame, no longer loads those providers.

### Removed

- The public `/widget-demo.html` page. It was served without a sign-in, so
  anyone could start conversations and calls from it, and it pointed at one
  hard-coded development widget. Use the widget test page instead.

### Fixed

- A widget bootstrap request whose `Origin` uses a non-web scheme (for example
  `file:` or an application scheme) answered 500 instead of 403.

## [1.6.0] - 2026-09-18

Video calls grow from a 1:1 conversation into a supervised, configurable
channel: screen sharing on both sides, a scene planner for up to four tiles,
supervisor monitor, whisper and barge, a media library for the waiting
playlist and a Widget Studio preview of every video setting and call state.

### Added

- Screen sharing and scenes in video calls. The visitor and the agent can share
  a screen as a second stream that ends with the browser's stop control. A
  scene planner arranges one to four tiles (cameras and shared screens) as
  agent only, side by side, picture in picture or the new **Spotlight**; a
  shared screen becomes the main tile with compact cameras beside or below it,
  and every frame keeps 4:3 on the widget while the agent desktop fills its
  stage.
- Supervision of video calls. The eye button on a video row in **Supervisor →
  Monitor → Interactions** opens a dialog that joins the room without devices
  in the first permitted mode: **Monitor** (silent), **Whisper** (heard by the
  agent only) or **Barge** (a third tile for everyone). Each mode is its own
  permission (`calls:supervise.listen|whisper|barge`) inside the supervisor's
  data scope, one supervisor per session. The agent desktop shows a
  "Supervisor listening / whispering / joined" badge, the visitor sees a
  supervisor only while barging, and the interaction records
  `video_supervision_started`, `_mode` and `_ended` events.
- Video media library. **Widget Studio → Video → Waiting playlist** is an
  ordered editor (move up and down, remove, **Add a link**) with a library of
  uploaded mp4/webm files up to 64 MB, stored through the configured storage
  driver (local disk, S3 or Azure) and served to the public widget with byte
  ranges from `/api/video/media/[id]`. The playlist loops one item or rotates
  through all, and plays with sound by default (`channels.video.waiting.sound`,
  **Play with sound**), since the visitor has already pressed Start call.
- More video settings in Widget Studio (`channels.video`): available scenes and
  the default scene, picture-in-picture thumbnail size (10–50 % of the main
  frame), the enlarge button with a size preset (50 %, 75 %, 90 % or full
  screen), panel size following the widget or the video with its own width and
  height, controls docked below, on top or floating over the video with
  configurable opacity and size, and handoff notices with their duration
  (`notices.enabled`, `notices.seconds`, 1–30 s). Settings of the first video
  release (`defaultLayout`, `waitingMedia`) migrate when the configuration is
  read.
- Live preview of the video surface in Widget Studio with a call-state
  selector: before the call, connected with the agent, waiting in the queue
  with the playlist playing, the agent sharing a screen and a supervisor as a
  third tile. The preview takes the video panel size and follows every
  setting as it is edited.
- Video offers ring outside the Agent Desktop: `video` joins the interaction
  notification channels, so the portal header shows "New video call" and the
  doorbell tone loops until the offer is answered. **Admin → System settings →
  Interaction sounds** gets a video row; email, chat and video are on by
  default, WhatsApp and SMS off.
- Personal interaction sounds. **Profile → Notifications** has the same editor
  as the system settings (volume and, per channel, enabled, tone, loop and a
  preview) with a "Using system settings" / "Personalized" badge and a reset.
  Only the fields a user changes are stored, so everything else keeps
  following the system settings (`GET/PUT /api/user/notification-sounds`).

### Changed

- The handoff timeline no longer renders under the controls of the video
  widget. While waiting, a card on the video shows the current handoff message
  above the floating controls; once connected a short pill appears over the
  frame. Both hide after the configured notice duration.
- Floating controls are anchored to the visitor's own frame in the side-by-side
  and spotlight scenes instead of straddling the edge between two frames; over
  a thumbnail or with the own camera hidden they keep the bottom of the scene.

### Fixed

- Uploads above 10 MB failed with "Widget operation failed" because the proxy
  body buffer truncated the request. The limit is 110 MB, which also covers
  100 MB chat attachments, and an unreadable upload form returns a clear 400.
- Long file names in the playlist and the media library widened the Widget
  Studio configuration pane, and the floating-panel opacity and size fields
  ran into each other.
- After a participant left a video room (for example a supervisor who had
  barged in) the agent and the visitor kept a black frame with that
  participant's name, and a following transfer showed "No stream registered
  with the id" in the widget. Streams of participants who left are neither
  rendered nor re-subscribed.

### Upgrade notes

- Schema changes are additive and applied at startup: the `cc_video_media`
  table and the `acd_video_sessions.supervision` and
  `users.notification_sounds` columns.
- The larger upload limit is part of the application configuration
  (`next.config.mjs`), so it needs the new build and a restart.
- Uploaded waiting videos live in the storage driver of the installation; with
  local storage, keep that directory on a persistent volume.

### Known limitations

- Telnyx room compositions mix every audio source, so a supervisor's whisper
  is audible in the call recording.
- Video Rooms have no server-side subscription policy: who hears a whispering
  supervisor is decided by the Contact Center clients.
- Compositions record the two camera streams; a shared screen is not part of
  the recording.

## [1.5.0] - 2026-09-18

Video becomes a Contact Center channel. A visitor starts a video call from the
web widget, waits in a queue like any other interaction and talks to an agent
who accepts, transfers and wraps it up from the desktop, with one recording of
both sides in the interaction history.

### Added

- **Video channel** (`video`): "Voice & Video Call" in the web widget starts a
  Telnyx Video Rooms session routed straight to a Contact Center queue. The
  visitor picks the camera state on a pre-join screen, waits in the queue with
  a muted waiting playlist and the handoff timeline, then talks to the agent
  1:1 with switchable layouts (agent only, side by side, picture in picture)
  on both sides; the camera can be turned on or off during the call. Agents
  accept, decline, transfer (queue or agent, inside the same room) and end
  video calls from the desktop with the usual wrap-up; the channel is
  exclusive like voice and is enabled per queue and per agent in the channel
  utilization settings. Telnyx records both participants and Contact Center
  composes one mp4 with audio after the call; history shows the timeline and
  a video player on the Recording tab. Widget Studio → Video configures the
  queue, camera default, recording layout and the waiting playlist
  (`channels.video`).
- Video frames on the widget keep a top-aligned 4:3 rectangle with the
  picture-in-picture thumbnail pinned inside the scene, the controls sit in a
  dock under the video, and an enlarge button opens the call in a modal fitted
  to the frames. The agent desktop fills its stage edge to edge.

### Fixed

- A chat, messaging or video reservation whose offer execution had already
  finished without releasing it (for example an older node that did not know
  the channel) kept the agent Busy with no interaction. The reconciler's
  orphan sweep now releases such claims, and **Supervisor → Operations** lists
  chat, messaging and video capacity with a "Release capacity" action for
  reservations that no live offer or assignment owns (`release_native_capacity`,
  audited like the voice recovery).
- When the visitor and the agent left a video call at the same moment, the
  room session was ended twice and the second attempt surfaced as an error.
  The session ends once.

### Upgrade notes

- The schema is additive and applied at startup (`acd_video_sessions`).
- Room and composition webhooks need this installation to be reachable over
  public HTTPS (`TELNYX_WEBHOOK_BASE_URL` or `APP_BASE_URL`), like WhatsApp.
- The channel starts switched off: choose a queue under **Widget Studio →
  Video**, publish the widget, and enable video for the queue and its agents in
  the channel utilization settings.
- On a multi-node installation upgrade every node. A node that does not know
  the channel can leave a video reservation behind; **Supervisor → Operations**
  releases it.

### Known limitations

- Calls are 1:1 between a visitor and an agent. Supervision, screen sharing
  and an uploaded waiting-video library arrive in 1.6.0.
- The recording is available after Telnyx finishes the composition, shortly
  after the call; it is not transcribed.

## [1.4.0] - 2026-09-17

The web widget voice call gets a face: real-time AI avatars from HeyGen
LiveAvatar and Anam, configured per widget in Widget Studio and driven by the
assistant's audio.

### Added

- Real-time AI avatars (HeyGen LiveAvatar and Anam) in the web widget voice
  call, configured per widget in **Widget Studio → Avatars**: show the avatar
  in web calls, provider, avatar (featured catalog plus a browse-all picker
  with every look), display format (portrait / landscape), the **expanded
  view** the expand button opens (full screen or a centered modal 25%, 50%
  or 75% of the screen width, sized to the avatar's aspect ratio) and the
  embedded appearance (position above or below the call controls, maximum
  height, corner radius, padding, background, fill / fit, crop focus, expand
  button, subtitles on the embedded avatar with their position and text size). With the live transcript turned
  off the avatar stretches down to the message input. The settings are part of the widget
  revision (`channels.voice.avatar`, `components.voice.avatar`), so the
  Studio preview shows the avatar and publishing verifies the selected avatar
  against the provider catalog. The loader grows the embedding iframe (with a
  dimmed backdrop for the modal); the panel drives the avatar from the
  assistant pre-playout audio and falls back to the waveform on any provider
  error. Provider keys (`LIVEAVATAR_API_KEY`, `ANAM_API_KEY`) stay
  server-side; the browser only receives short-lived session tokens from
  `/api/widgets/[publicId]/avatar-session`, authorised by the voice session
  token of the widget and limited to the avatar of its published revision.
  Switching between the embedded and expanded views keeps the avatar session
  and video running, and the expanded view stays open across Connect and
  hangup.
- TTS expression tags in assistant transcripts (`<break time="0.3s" />`,
  `<emotion>`, `[laughter]`, …) are shown as small badges in the web widget
  voice transcript and the assistant test phone instead of raw markup, as in
  the Demo Portal; subtitles strip them.

### Fixed

- Saving an AI assistant that has a shared (Tools Library) tool attached — for
  example the Contact Center chat handoff tool a published widget attaches —
  failed with "Webhook tools names must be unique": Telnyx lists attached
  shared tools inside `tools` and the editor sent them back inline, creating a
  second tool with the same name. The save route now sends only inline tools,
  attaches and detaches shared tools through the dedicated endpoint to match
  the saved list, and rejects duplicate webhook names with a clear message
  before calling Telnyx.
- The web widget voice panel no longer shows the "Transferring the
  conversation to the … queue" handoff step after the visitor hangs up an AI
  call that was never handed to a queue.

### Upgrade notes

- Avatars need a provider key on the server: `LIVEAVATAR_API_KEY` (optionally
  `LIVEAVATAR_SANDBOX=true` for free sandbox sessions) or `ANAM_API_KEY`; see
  `sample.env`. Without a key the widget keeps the waveform.
- Avatars are off until switched on per widget under **Widget Studio →
  Avatars** and published. There is no schema change.

## [1.3.0] - 2026-09-17

Roles and permissions replace the fixed owner / admin / supervisor / agent
checks. Administrators build roles from a catalogue of screens and operations,
narrow them to queues, teams, campaigns and channels, and every API route, page
and menu entry follows the result.

### Added

- Roles and permissions: a permission catalogue in code (90
  grantable screens, every managed object with read / create / update /
  delete and named operations, scope anchors for queues, teams, campaigns and
  channels), a `cc_roles` table with four immutable system roles and ten
  shipped position roles (Team Leader, Quality Manager, Workforce Analyst,
  Reporting Analyst, Compliance Auditor, Campaign Manager, User Administrator,
  Routing Administrator, Conversation Designer, Channel Administrator) seeded
  once and never overwritten, and a `cc_authz_audit` trail of every role and
  assignment change. **Admin → Configuration → Permissions** (last entry of
  the rail) lists roles and opens a full-page editor with the screen tree,
  the operations matrix, scope modes All / Selected / Own and the audit
  history; system roles are read-only and can be cloned, edited shipped roles
  can be restored. The user sheet picks roles from the roles table. Role
  assignments are validated (unknown keys, owner protections, delegation:
  nobody grants what they do not hold) and pushed to affected users as
  `authz_changed` so menus and API access follow within seconds.
  `/api/auth/me` and the mobile sign-in payload return `permissions`,
  `screens` and `scopes`; `useAuth().can()` and `<Can>` gate UI.
- Data scoping for roles: a role's scope
  now narrows what its assignees see and change. Queues, teams and campaigns
  combine with *or*, channels with *and*; **Own** resolves from the assignee's
  queue, team and campaign memberships at request time, and a leader without a
  team sees their own data rather than nothing or everything. The scope is
  applied per grant (an `agent` role beside a scoped Team Leader role does not
  widen the monitor) across the supervisor monitor (dashboard, stream, live
  interactions), queue and agent statistics, interaction history and detail,
  analytics and reporting, quality evaluations (list, dashboard, detail, AI;
  evaluations can only be created for interactions in scope), recordings
  (list, stream, proxy), campaigns (list, detail, execution, messaging) and
  the users and queues administration. New **Admin → Configuration → Teams**
  screen (before Permissions) creates teams, picks their members and is the
  source of the Teams scope; the scope editor lists teams from it. Deleting a
  queue or a team or archiving a campaign removes it from every role scope,
  audited as a scope cascade; a selection emptied this way keeps meaning
  "nothing" until an administrator picks a new one.
- Menus, section rails and pages follow the permission catalogue. Sidebar items name their screen and appear when a
  role grants it; section rails (Configuration, System, Automations, AI,
  Monitor, Analytics, Quality, Outbound Dialer, Agent Desktop, Email, SMS,
  WhatsApp) hide sections a role does not grant and open the first granted
  one; the Data Sources tiles do the same. Direct navigation to a page whose
  screen the roles do not grant is refused by the server and lands on the
  home page with a notice naming the missing screen; a stale client renders
  an access notice instead of the page. The home page opens the first granted
  screen (agent → supervisor → admin). Create, import, publish, archive and
  delete buttons, status changes, listen/whisper/barge and campaign controls
  are shown only to users holding the matching operation.

### Changed

- Permissions decide. Every API route goes through the `withPermission` guard,
  and every route, page and menu entry is decided by the permission catalogue
  alone; the role-name checks that preceded it are gone.
  The supervisor role keeps the assistant list, text-to-speech and the
  call-flow monitor it had; agents keep their desktop actions (AI
  conversation views, form submissions, wrap-up, their own recordings) through
  `agent:self`; listen, whisper and barge are checked as separate operations.
  A repository test refuses any route that reintroduces a role-name check or
  names a permission the catalogue does not know.
- Assigning the system role **Agent** no longer requires the assigner to hold
  the agent grants: it is the base role every person needs, so a user
  administrator without desktop access can create and manage agents (decision
  D-23). Every other role still follows the delegation rule.

### Security

- Every API route now declares who may call it. Routes that previously relied on
  implicit access go through the permission guard at the level their screens
  need, a repository contract test fails on any new route without a guard or a
  documented exemption, and the call-flow HTTP tester refuses loopback,
  link-local, private and metadata targets before sending a request.
- The remaining API routes moved from local admin checks, inline supervisor
  checks and the owner-only dialer helper to the same permission guard, so every
  route names the permission it needs. Routes with a self rule (own status, own queues, own
  interactions, own recordings, own statistics) distinguish "elevated" access
  explicitly. Channel administration and widget wrappers, contacts, tasks and
  KB articles (with their API-key access) go through the guard too. The
  Outbound Dialer is available to administrators as well as owners (menu, page
  and APIs).
- Roles and permissions were put through a code review and a follow-up security
  audit before release, and the findings of both are fixed in this version. They
  covered role assignment and delegation, the consistency of a role's data scope
  across runtime checks and queries, session handling for deactivated accounts,
  and the grants required by individual dialer and reporting resources. The
  findings themselves are recorded internally rather than published here.

### Fixed

- Roles and permissions: the conversation preview and its attachments decide
  by the permission and the data scope instead of role names, so a Team
  Leader opens the conversations of their team; a Configuration tile links
  to the first granted page of the group (a Routing Administrator no longer
  lands on a refused Users page); a role with only the agent configuration
  screen opens it as home; the role editor keeps permission keys an older
  application version does not know; wrap-up codes no longer claim a queue
  scope. The IAM policy for the S3 artifact retention names the workflow's
  actual prefix.
- Roles and permissions, found in the dev-environment acceptance: a signed-in
  user without a voice grant (Team Leader, QA reviewer, campaign manager) was
  sent to the sign-in page every ~35 s because the telephony provider treated a
  refused voice token as an expired session; the campaign list failed for a
  campaign-scoped role; status changes between agents now require the elevated
  grant; and the role editor showed a scope list emptied by a cascade delete
  (team or queue removed) as **All**, so saving the role untouched would have
  widened it — stored scopes are now read leniently in the role view and in the
  assignment check, as they already were for enforcement.
- A supervisor whose role is narrowed to channels could not open any
  conversation, attachment, email draft or transcription, because the scope
  check did not know the interaction's channel. It is read from the work item,
  and a malformed id is refused without a database lookup.
- Assigning two roles with different scopes to one user was refused. The
  delegation rule is checked role by role, each role's permissions against
  that role's own scope.
- Messaging campaigns: a variable used only in an email subject override had no
  mapping row in the campaign editor although the server required it; contacts
  held back by the test-mode allowlist are named in the audience summary
  instead of "No problems found"; the unsaved-changes gate of the test send
  and the audience validation also covers the campaign name, the DNC list and
  the contact-list filter.
- A DNC list could be imported under a match strategy other than the one on
  screen when the strategy was changed and a file uploaded at once. The upload
  waits until the changed strategy is saved.
- The S3 artifact retention step reported success although every delete was
  denied; it now stops on the first failed batch.

### Upgrade notes

- Schema changes are additive and applied at startup (`cc_roles`,
  `cc_authz_audit`). The four system roles and the ten shipped position
  roles are seeded once; existing users keep their owner, admin, supervisor or
  agent role and the access it had.
- There is no rollout switch: permissions are enforced as soon as this version
  starts. Integrations calling API routes that used to answer without a
  session (the AI assistant, tool, insight and integration proxies, TTS,
  translation, the media listing, the call-flow helpers) must now
  authenticate as a user holding the matching permission.
- The Outbound Dialer is available to administrators as well as owners.
- The IAM policy for S3 artifact retention ships as a document and is not
  applied by the upgrade.

## [1.2.0] - 2026-09-16

Messaging campaigns reach every text channel: WhatsApp and email broadcasts
join SMS, and the first SMS release is hardened after review — pacing across
worker nodes, pause and stop inside a batch, reply attribution, template
safety and the campaign editor.

### Added

- Broadcast campaigns run on WhatsApp and email as well as SMS. WhatsApp
  campaigns send an approved Meta template from a mapped number, filling its
  positional variables from contact fields; email campaigns render a Telnyx
  email template from a sending-enabled mailbox with an optional subject
  override, From name and Reply-to. The workspace template category, consent and
  unsubscribe policies from Settings → Messaging campaigns are enforced at send
  time, and delivery evidence from both channels reaches the campaign ledger.
- SMS templates: an editable footer text per template under **Append footer**
  (empty keeps the workspace footer), the emoji picker from the agent composer
  inserted at the cursor, and the WhatsApp language catalogue with flags and
  name search shared by both template builders.

### Fixed

- Messaging campaign pacing counted only messages the provider had already
  accepted, so freshly claimed rows were invisible to the budget: with more than
  one worker node a campaign could exceed its per-minute, per-hour, per-day,
  in-flight and total limits. Every window now prices claimed rows too, and
  claims that never reach the provider are released instead of held.
- Pausing or stopping a campaign mid-batch did not stop the batch. The runner
  re-reads the campaign before each message and returns the rows it had claimed,
  so a pause takes effect on the next message rather than after up to five
  hundred.
- `Max attempts per contact` under Settings → Messaging campaigns was never
  applied; the campaign retry policy alone decided, so contacts could receive
  more messages than the workspace allowed. The tighter of the two now wins.
- A failure reported after the provider accepted a message scheduled a resend,
  contradicting the documented contract and duplicating messages the customer
  may already have received. Delivery-phase failures are now terminal.
- An inbound reply marked every campaign message ever sent to that address as
  replied, across campaigns and sending numbers. Only the newest message from
  the number or mailbox that received the reply is attributed, and email replies
  are attributed at all, which they previously were not.
- Delivery reconciliation wrote a message off as unconfirmed before its last
  poll ran, discarding the result of that poll. Email messages joined the same
  queue without an adapter, so they burned five attempts without a single query
  and were written off after ten minutes. The last poll now decides, and email
  is reconciled through its recipients resource.
- `Pause on backlog` under Settings → Messaging campaigns did nothing. Sending
  now waits while more inbound messages of that channel are queued than the
  limit allows.
- A WhatsApp marketing template could be broadcast to a whole list with the
  consent requirement switched on but no consent field configured, and a
  template with an image, video or document header could be started with no
  media, which the provider rejects for every message. Both are refused at save,
  start, preview and send.
- An email template using Liquid beyond a plain `{{variable}}` — a filter such
  as `{{ name | upcase }}`, an index, a tag — was treated as safe and the raw
  expression was delivered to the customer. Every unsupported construct is now
  detected, in the template and in the subject override.
- A variable used only in a campaign's subject override was never mapped and
  never reported as missing, so the campaign sent a truncated subject to the
  whole list. Override variables are part of the mapping, the missing-value
  check and the audience estimate.
- A WhatsApp template could be paired with a number from another WhatsApp
  Business Account when more than one is connected; the campaign started and the
  provider rejected everything. The pairing is verified before the first batch.
- Audience validation ignored the test-mode allowlist, so the estimate promised
  the whole list while the runner suppressed nearly all of it. Gated contacts
  are counted and explained in the preview.
- An SMS template used by a ready, running or paused campaign could be edited,
  changing the content of messages that campaign had not sent yet. Editing is
  refused on the same terms as archiving and deletion.
- The opt-out footer was matched anywhere in the message, so a short footer such
  as `STOP` was considered present in "Stop by our store" and never appended.
  It now counts only as its own line or on a word boundary at the end.
- The SMS template builder allowed saving a template longer than the workspace
  segment limit, which the campaign runner then refused to send. The limit from
  Dialer → Settings blocks the save and is named in the warning.
- `Default from name` and `Default reply-to` under Settings → Messaging were
  shown as placeholders but never applied, so replies went to the sending
  mailbox. They are used when the campaign leaves the field empty, and a test
  send now uses the same headers as the campaign it tests.
- The campaign editor offered **No footer** without saying that a workspace
  policy requiring the opt-out footer overrides it.
- Every free-text field in the messaging settings card and the campaign editor
  swallowed spaces: **From name**, **Reply-to**, the opt-out footer, the
  unsubscribe group, the subject override, a variable fallback and the WhatsApp
  header URL. Both forms re-derive their values from the shared normalizers on
  every render, and those trim, so the space just typed was removed before the
  next keystroke and a multi-word value could not be entered at all. The fields
  keep what is being typed and adopt the normalized value when they lose focus.
  The same fix applies to the numeric settings, which jumped back to their
  minimum as soon as the field was cleared to type a new value.
- **Dialer → Settings → Messaging campaigns** still described WhatsApp and
  email as arriving in a later phase and would not let either channel be
  enabled, although broadcast campaigns on both shipped with the channels
  themselves. All three channels can now be switched on.
- The campaign editor offered a messaging channel that is switched off under
  Settings without saying so, and the first sign of it was Start being refused.
  The channel is still selectable, so a campaign can be prepared in advance, but
  the option and the form now say that Start is refused and a running campaign
  is paused until the channel is enabled.
- **Send a test message** and **Validate audience** in a messaging campaign
  failed with "Test messages apply to messaging campaigns only" whenever the
  campaign on screen had not been saved. Both act on the stored campaign, and
  **New campaign** stores a voice campaign before a channel is chosen, so
  switching an existing campaign to SMS or WhatsApp left the stored row as a
  voice campaign while the editor already showed the messaging form. Both
  controls are now disabled until the campaign is saved and say so, and the
  server, if it is ever called directly, names the control that fixes it
  instead of describing the campaign the caller cannot see.
- The SMS template builder previewed a hard-coded opt-out footer, so **No
  footer** never removed it and the preview could differ from the sent message.
  The preview now uses the workspace policy from Dialer → Settings → Messaging,
  and a template set to **No footer** explains when a required footer is still
  appended.
- The messaging campaign editor rendered its preview in a phone mock-up beside
  the form, which collapsed the message card in the campaign drawer. The
  preview is now inline text under the rendered destination and segment counts.
- Selecting a template in a messaging campaign crashed the Outbound Dialer with
  a blank screen (React "Maximum update depth exceeded"). The template variable
  list was rebuilt on every render, so the header save action re-registered in a
  loop. It is memoized, and a browser regression covers the real campaign form.
- The campaign configuration panel laid itself out for the browser window
  instead of the 380px drawer it is rendered in, so it scrolled sideways and cut
  the left edge off every label, a long template name stretched the column, and
  the empty-catalogue hint was rendered as the selected value inside the
  template field. The panel forms are container-queried: fields, sender lists
  and variable mapping stack into one readable column, long option labels are
  truncated, and the hint sits under the field. A browser regression fails if
  any campaign form makes the panel scroll sideways.
- Changing an agent status returned the status read before the write together
  with the pending fields read after it, so the supervisor view could briefly
  show Busy with no pending status while the break had already been applied.
- A queue item that became unroutable because no agent matched its skills kept
  showing the previous diagnostic, usually blaming agent status. The router
  records the replacement reason and the monitor names it.
- `GOOGLE_MAPS_KEY` was not passed to the Docker image build, so production
  bundles shipped without the Maps Embed key and the location preview silently
  fell back to the keyless embed.

### Upgrade notes

- WhatsApp and email campaign channels start disabled, like SMS in 1.1.0:
  enable them under **Dialer → Settings → Messaging campaigns** and keep test
  mode with an allowlist on until the first live run is accepted.
- WhatsApp campaigns need an approved Meta template and a number mapped to a
  Contact Center messaging profile; email campaigns need a Telnyx email
  template and a sending-enabled mailbox.
- Docker builds pass `GOOGLE_MAPS_KEY` as a build argument; rebuild the image
  for the Maps Embed key to reach the bundle. There is no schema change that
  needs a manual step.

### Known limitations

- Campaigns are still broadcasts sent by the worker without agents;
  agent-assisted sending, scheduling and channel fallback sequences are not
  available.
- Live provisioning acceptance of the messaging campaigns has not been
  completed in this release.

## [1.1.0] - 2026-09-15

Messaging becomes a first-class channel family in both directions. Customers
reach Contact Center over SMS and WhatsApp next to chat and email, with native
inbound routing, agent replies, delivery evidence and opt-out handling. The
Outbound Dialer gains messaging campaigns, starting with SMS broadcasts that
send an approved template to a contact list and hand every reply back to the
queue that owns the sending number.

### Added

- Messaging campaigns in the Outbound Dialer (phase 1: SMS). Campaigns choose
  the SMS channel and run in Broadcast mode: the ACD worker sends one template
  per contact from the selected queue numbers, paced by workspace limits
  (batch size and interval, per-minute/hour/day windows, per-number capacity,
  in-flight cap), with send-time suppression (DNC, STOP opt-outs, consent
  field, callable window, test-mode allowlist), provider outcome
  classification (throttling backs off, transient failures retry, sender
  problems and failure-rate spikes auto-pause), delivery evidence on the
  attempt ledger and reply attribution. Replies reach queues through the
  inbound rules of the sending number.
- Admin → SMS → Templates: local SMS templates with `{{variable}}`
  placeholders, category, language, opt-out footer mode, sample values, a
  GSM-7/UCS-2 segment counter and a phone preview; deep link at
  `/admin/sms/templates`.
- Campaign editor for messaging channels: sender numbers and strategy,
  destination fields and consent check, template with variable mapping
  (auto-map from contact-list columns), live preview per sample contact,
  audience validation and test sends, and per-campaign pacing that may only
  tighten the workspace limits.
- Dialer → Settings → Messaging campaigns: enabled channels, batch limits,
  attempts and retries, safety breakers and test mode, callable defaults,
  reply attribution, per-channel rate limits and SMS compliance settings.
- WhatsApp locations, contact cards and reactions: shared locations render a
  static map preview (OpenStreetMap tiles, no key required) that opens a larger
  map modal with zoom and external map links, agents send a
  location from a dialog with address search (server-side Nominatim proxy,
  `GEOCODER_URL` for a self-hosted endpoint) and a map preview, send up to
  five contact cards built from the Contacts directory, and react to customer
  messages from the bubble. Customer reactions and quoted replies are pinned
  to the message they refer to instead of appearing as separate bubbles.
- Pending agent status: a break status chosen while an agent is Busy or in
  Wrapup is stored as pending, blocks new offers on every channel, and applies
  when the last interaction ends. The header selector shows a dashed clock chip
  next to Busy with a cross that cancels the pending status, marks the pending
  status in the dropdown, the supervisor monitor shows the pending chip and
  marks it in the status dialog, and queue waiting reasons name the blocking status
  (`Agent status blocks offers (Away pending)`). Profile, agent-status, agent
  snapshot, monitor statistics and queue-agent APIs return `pendingStatus` and
  `pendingSince`.
- Native WhatsApp channel: WhatsApp Business Account resolved on the primary
  Telnyx key with a backup-key fallback, signed messaging-profile webhook (both
  account keys accepted), per-number routing through a Contact Center messaging
  profile, durable inbound routing with media download, agent replies as durable
  send sagas (text, image, video, audio, document, sticker, approved templates
  when the 24-hour window is closed), delivery evidence including read receipts,
  a Pexels photo picker in the composer, and an Admin → WhatsApp section with
  Numbers, Details (credentials, webhook, messaging profile, WABA settings),
  Templates, Phone numbers, Delivery and AI Copilot.
- WhatsApp appears in every supervisor channel filter, chart series, history
  row and KPI as well as on the agent dashboard; the WhatsApp interaction card
  and incoming-offer icon on the Agent Desktop use the channel's green tone.
- Native SMS channel: signed Telnyx messaging-profile webhook, durable inbound
  routing to queues by receiving number, agent replies as a durable send saga
  with `message_send_updated` SLA evidence, carrier delivery states on message
  bubbles, opt-out (STOP/START) handling, and an Admin → SMS section for
  messaging profiles, number-to-queue mapping, delivery and AI Copilot.
- SMS composer counter with GSM-7/UCS-2 encoding, parts, characters per part and
  remaining characters, plus the shared emoji picker.

### Changed

- Dialer → Settings is split into selectable section cards (Outbound settings,
  Inbound priority, Allowed Numbers, Answered without agent, Time Zone
  Settings, and Messaging campaigns · Shared / SMS / WhatsApp / Email). The
  centre view previews every section's current values; the context panel
  edits only the selected card, and Save settings persists all sections.
  Settings fields now use short one-line labels with the explanation behind an
  info icon so inputs stay aligned, and Allowed Numbers is edited as a
  searchable scrolling list instead of a dropdown.
- Text-channel predicates in ACD Core and the Agent Desktop derive from the
  channel registry (`MESSAGING_CHANNELS`, `isMessagingChannel`) instead of
  hard-coded chat/email lists. Agent session capabilities and the online
  predicate are built per released messaging channel.

### Fixed

- WhatsApp agent replies were rejected by Telnyx with error 40305 ("'from'
  address ... not associated with the sending messaging profile") because the
  send payload omitted `messaging_profile_id`, which is required for
  WhatsApp-only numbers. The number's Contact Center messaging profile is now
  sent with every text, media and template message, and a number mapped
  without a profile fails fast with an actionable message.
- A break status chosen while Busy was persisted silently, so the agent kept
  seeing Busy with free capacity while the router refused every new text
  interaction with a generic "No agents available" reason. The pending status
  is now visible everywhere and the router journals `no_agent_reserved`
  diagnostics once per distinct outcome instead of once per tick.
- Profile status updates return the domain error and status code instead of a
  generic 500 when Core rejects the requested status.
- Supervisor interaction history no longer shows SMS delivery receipts as
  "Message Delivery Updated" phases and journey steps. The Core history view
  keeps its own timeline marker ahead of event payload fields, so evidence
  events with a `source` field stay out of the routing timeline.

### Upgrade notes

- Schema changes are additive and applied automatically at startup: the new
  messaging tables and the campaign, ledger and template columns are created by
  the usual schema bootstrap, with no manual conversion step. The bootstrap does
  take a brief exclusive lock on `outbound_attempt_ledger` while it builds five
  indexes and validates the widened CHECK constraints. On an installation with a
  large attempt history, plan the first start of this release as a short
  maintenance window, or create the indexes with `CREATE INDEX CONCURRENTLY`
  beforehand so the bootstrap finds them already in place.
- Messaging campaign channels start disabled. Enable SMS under **Dialer →
  Settings → Messaging campaigns** before a campaign can be started, and keep
  test mode with an allowlist on until the first live run is accepted.
- The messaging channels need provisioning that is not part of the upgrade: a
  Telnyx messaging profile whose webhook points at this installation, numbers
  mapped to queues, 10DLC or toll-free registration where the destination
  requires it, and a connected WhatsApp Business Account for WhatsApp.
- `GOOGLE_MAPS_KEY` is the configured name for the Maps Embed key used by the
  WhatsApp location preview; installations that already set
  `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` keep working, and without any key the
  keyless Google embed is used.
- No documented API, webhook or environment contract was removed, so this is a
  backward-compatible minor release under the internal documentation.

### Known limitations

- Outbound messaging campaigns cover SMS. WhatsApp and email broadcasts reuse
  the same foundation and arrive in a later release.
- Campaign messages are sent by the worker without agents. Agent-assisted
  sending, scheduling and channel fallback sequences are not available yet.
- `POST /v2/messages` has no idempotency key, so a lost provider response is
  recorded as unconfirmed instead of being resent; those messages need a manual
  decision.
- Sending MMS and quoting an earlier WhatsApp message from the composer are not
  supported; inbound media, locations, contact cards and reactions are.
- Live provisioning acceptance for the messaging campaigns has not been
  completed in this release.

## [1.0.0] - 2026-09-14

The first officially versioned baseline of Telnyx Contact Center brings the
existing voice, messaging, AI, and supervision capabilities into one release.
It establishes the compatibility policy described in the repository's
the internal documentation.

### Platform baseline

- Voice agent desktop with WebRTC calling, ACD queues, skills-based routing,
  hold, consult and transfer, recording, transcription, and wrap-up.
- Outbound campaigns and dialer controls, with agent capacity and lifecycle management.
- Native chat and web widgets with AI-to-agent handoff, attachments, and conversation context.
- Email inbox administration, replies, drafts, templates, attachment previews,
  transfer wrap-up, and shared AI Copilot assistance.
- Supervisor monitoring, interaction history, multichannel analytics, and SLA reporting.
- AI Assistants, Tools Library, Insights, MCP integrations, visual call flows,
  role-based administration, and configurable interaction notifications.

### Added

- A version label beside the user profile and an **About Contact Center** dialog
  available to every application role, with build details and copyable support information.
- Build-time version, commit, release channel, and UTC build date, shared by the
  browser, server version endpoint, and Docker artifact metadata.
- A canonical changelog used to generate in-app release notes and GitHub Releases.
- Release validation and a tag-driven publishing workflow. Development builds
  are explicitly identified and do not present themselves as stable releases.

### Upgrade notes

- This is the first formal version boundary; earlier `0.1.0` labels did not
  identify a particular release. Record the previous commit before upgrading.
- The versioning change requires a new application build. It introduces no
  database schema migration or provider configuration change.
- Updating an older installation to the entire baseline can include earlier
  database and routing changes. Review the intervening commits and deployment
  documentation, back up application data, and validate the target installation.
- Published release tags identify source code. Publishing a release does not
  update an existing installation; operators deploy a chosen artifact separately.

### Known limitations

- WhatsApp and SMS notification settings are preparatory; they do not indicate
  that these channels are delivered in this baseline.
- Word previews run inside CC: DOCX has a simplified HTML layout and legacy DOC
  has a text-only preview. Download the original for full formatting and page layout.
- Browser audio permissions can require an initial user gesture for notification sounds.
- Builds created without Git metadata or a supplied build snapshot show an
  unavailable commit and the development channel.

## Historical changes (before formal versioning)

These entries preserve the previously published application changelog.

### 2026-07-11 — AI Tools Library and Insights administration

Added Admin workspace pages for Tools Library and Insights, including filtering,
pagination, create/edit sheets, per-tool editors, webhook testing, assistant
assignment, and delete flows. Insights includes cards, schema and instruction
editing, group editing, and assign/unassign APIs.
PR #1243

### 2026-07-11 — Telnyx AI Assistant administration

Added the Admin AI Assistants list, create, and editor views covering Dashboard,
Agent, Voice, Workflow, Integrations, Insights, Calling, Messaging, Widget,
Privacy, and Conversations. Includes conversation details, recording playback,
transcript seeking, costs, version actions, traffic distribution, chat, call,
clone, save-as-version, and deletion.
PR #1242

### 2026-07-10 — Agent Assist read-back and suggestion fixes

Improved compact read-back, ordinals and hyphen handling, and a stuck suggestion race condition.
PR #1240

### 2026-07-10 — Telnyx OpenAPI spec refresh

Updated the Telnyx OpenAPI specification used by the application.
PR #1241
