![APS (Forge) DevOps Manager](media/banner.png)

# APS (Forge) DevOps Manager

Work with **Autodesk Platform Services (APS, formerly Forge)** without leaving VS Code. Browse OSS buckets and ACC / BIM 360 hubs, launch Model Derivative translations and Design Automation work items, manage webhooks, and keep your OAuth keys safe in the operating system keychain.

Built for cloud developers and BIM developers. Every developer uses **their own** APS app keys, so there is no shared quota, no middle server and nothing to trust except Autodesk and VS Code.

> Unofficial extension. It is not affiliated with or endorsed by Autodesk. Autodesk, Forge, Revit and BIM 360 are trademarks of Autodesk, Inc.

## Features

| Area | What you can do |
| --- | --- |
| **Connection** | Multiple credential profiles, region switch (US / EMEA), scope picker, **Test Connection** with per-API access check |
| **Buckets (OSS)** | List, create and delete buckets; upload (multi-part, large files), download, delete objects; copy Base64 URN or a signed download URL; right-click a file in the Explorer and choose *Upload to APS Bucket* |
| **Translations (Model Derivative)** | Translate to SVF2, SVF, OBJ, STL, STEP, IGES or IFC; ZIP assemblies with a root file; live progress; force re-translate; view or delete the manifest; experimental in-editor Viewer |
| **Hubs & Projects** | Browse hubs, projects, folders and files with a 3-legged (PKCE) sign-in; translate the latest version of any file |
| **Design Automation** | List engines, AppBundles and activities; inspect definitions; generate a work item skeleton from an activity; submit, track and read the report |
| **Webhooks** | List, create, activate, deactivate and delete webhooks (Data Management and Model Derivative events); create one straight from a folder |
| **Resilience** | Automatic token refresh before expiry, retry with back-off on 429 / 5xx, clear errors that say what to fix |

![How keys and tokens travel](media/architecture.png)

## Getting started

1. Create an app at [aps.autodesk.com](https://aps.autodesk.com) (Applications > Create) and enable the APIs you need.
2. In VS Code open the **APS DevOps** view in the Activity Bar and choose **Add Credentials**. Paste the Client ID and Client Secret.
3. Run **APS: Test Connection**. The extension requests a token and probes OSS, Model Derivative and Design Automation, then tells you exactly which API is not reachable.
4. Expand **Buckets (OSS)** and start working.

### 3-legged sign-in (Hubs and project files)

Hubs, projects and ACC / BIM 360 files need a signed-in Autodesk user.

1. In your APS app add the Callback URL shown by **APS: Copy OAuth Callback URL** (default `http://localhost:7878/callback`).
2. Run **APS: Sign In (3-legged, PKCE)**. Your browser opens, you approve, and the extension receives the code on a loopback listener bound to `127.0.0.1` only.
3. For ACC / BIM 360, the account admin must add your Client ID as a custom integration, otherwise no hubs are returned.

Single Page and Native apps have no Client Secret: leave the secret empty when adding credentials and set `apsDevOps.oauth.clientType` to `public`.

## Security model

* The Client Secret and the 3-legged refresh token are stored with VS Code **SecretStorage**, which uses Windows Credential Manager, macOS Keychain or libsecret on Linux. They are never written to `settings.json`, workspace files or logs.
* 2-legged access tokens live **only in memory** and are renewed shortly before they expire.
* The log channel scrubs bearer tokens, secrets and authorization codes before writing.
* The HTTP client refuses to send a token to any host other than `developer.api.autodesk.com`.
* The OAuth redirect is validated with a random `state` value and a PKCE `code_challenge` (S256).
* The Viewer preview gives the browser a separate, read-only `viewables:read` token.
* There is no telemetry and no server operated by the extension author.

## Regions

APS currently exposes two data regions for OSS, Model Derivative, Design Automation and Webhooks: **US** and **EMEA**. The extension routes every call to the region of the active profile (OSS `x-ads-region`, Model Derivative `/regions/eu`, Design Automation `europe-west`). There is no separate APAC region in these services today; APAC customers normally use US or EMEA, and ACC projects hosted in the Australia region are still reached through the Hubs view.

## Scopes

Default app token scopes: `data:read data:write data:create bucket:create bucket:read bucket:update bucket:delete code:all viewables:read`. Change them with **APS: Select Scopes**. Default user token scopes: `data:read data:write data:create account:read viewables:read`.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `apsDevOps.defaultRegion` | `US` | Region for profiles without one |
| `apsDevOps.scopes` | see above | 2-legged scopes |
| `apsDevOps.threeLeggedScopes` | see above | 3-legged scopes |
| `apsDevOps.oauth.callbackPort` | `7878` | Local port of the OAuth redirect |
| `apsDevOps.oauth.clientType` | `confidential` | `public` for Single Page / Native apps |
| `apsDevOps.translation.defaultFormat` | `svf2` | Preselected output format |
| `apsDevOps.translation.workflowId` | empty | Sent as `misc.workflow` for Model Derivative webhooks |
| `apsDevOps.http.timeoutMs` | `60000` | API timeout |

## Good to know

* The extension can tell you that the credentials are wrong, but Autodesk does not say whether the ID or the secret is the culprit. When the response allows it the message names one of them; otherwise it lists both with a checklist (spaces, quotes, swapped values, regenerated secret).
* Webhook callback URLs must be public HTTPS endpoints. `localhost` cannot be reached by Autodesk; use a tunnel or a test receiver while developing.
* The Viewer preview is experimental. If it does not load in your environment, use the manifest command and your own viewer.
* Deleting a bucket or an object cannot be undone.

## Commands

Open the Command Palette and type **APS**. Everything is also available from the view toolbars and context menus.

## Build from source

```bash
npm install
npm test
npx vsce package --no-dependencies
```

The extension has no runtime dependencies. CI builds the `.vsix` with GitHub Actions (see `.github/workflows`).

## License

MIT
