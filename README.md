# M365 PIM Manager

A Chrome and Edge extension that brings all your Privileged Identity Management (PIM) eligibilities together in one place: Entra ID roles and PIM for Groups.

## Features

- **One list, sorted by privilege.** Global Administrator is at the top and reader roles are at the bottom. A group ranks as high as the roles it grants. You can drag items into your own order.
- **Tabs:** Favourites, All, Roles, Groups, Active and Presets.
- **Favourites:** star any role or group to pin it to the Favourites tab.
- **Multi-select activation:** pick several items and activate them in one go. They share a justification and ticket number, and you can override both per item.
- **Auto-elevate:** the lightning button activates an item right away with your standard justification. Presets do the same for a fixed set of items, from a button or a keyboard shortcut.
- **Policy aware:** the extension reads each PIM policy (justification, ticket, MFA, Conditional Access authentication context, approval, maximum duration) and shows it per item. When a policy cannot be read, it learns the requirements from the first activation attempt.
- **Step-up sign-in:** roles that need MFA or an authentication context open a Microsoft sign-in window. The activation continues once you finish. MFA lasts for your sign-in session, as it does in PIM. For an authentication context the extension asks Microsoft for a new token on every activation, so a Conditional Access policy that wants a sign-in every time gets one, and without such a policy nothing pops up. Items in one activation that need the same context share a single sign-in.
- **Marker:** a fixed string you choose is added to every justification. Activations in your audit logs that lack the marker were made outside the extension, so they stand out.
- **Reactivate:** an active role or group with little time left can start over from the list or the Active tab. The extension deactivates it and activates it again for the default duration you set for that item (tick "Default for this item" in the Activate dialog), with the same justification and ticket. Any step-up sign-in happens before the deactivation, so cancelling it leaves your current access alone. PIM cannot deactivate in the first 5 minutes after activation, so until then Reactivate and Deactivate are disabled and a line under the item counts down.
- **Active view:** time remaining, reactivate, deactivate early, and cancel pending approval requests.
- **Notifications:** a desktop notification tells you when an activation starts and replaces itself with the result when it finishes. The extension itself only shows progress while an activation runs, so the notification is where the result appears, also after a keyboard shortcut or preset. Turn these off in Settings if you like; a failed activation always shows one. You also get a reminder before an activation expires (with a Reactivate button) and a notice when a request gets approved. **Send test notification** in Settings checks that your system shows them.
- Popup and side panel. Resize the popup by dragging its bottom left corner (double-click it to reset) or with the sliders in Settings, up to the browser limit of 800 x 600. The size is saved per device. Need more room? The tab button in the header opens the extension in a normal browser tab, or switches to it when it is already open. The theme follows your system. Settings, favourites and presets sync through your browser profile.

## Install

### Install from a release

1. Download `m365-pim-manager-<version>.zip` from the [latest release](https://github.com/Krekel81/M365-PIM-Manager/releases/latest) and unzip it to a folder you keep.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose that folder.

A release always has the extension ID `nhmmmjgfpiohelgiopgbocaeaknhlpen`. To update, replace the contents of the folder with the new release and click **Reload** on the extension. Your settings, favourites and presets stay. To install it on managed devices without Developer mode, see [Deploy with Intune](#deploy-with-intune).

### Build from source

Requires Node.js 20 or later.

```bash
npm install
npm run build        # Chrome: .output/chrome-mv3
npm run build:edge   # Edge:   .output/edge-mv3
```

Then load the `.output/chrome-mv3` (or `.output/edge-mv3`) folder unpacked as above. A build from source gets an extension ID of its own, so it keeps its settings apart from a release.

## Deploy with Intune

Every release also has a signed `m365-pim-manager-<version>.crx` and an `updates.xml`. Chrome and Edge install the extension from these by policy and check the update URL for new versions, so managed devices update on their own after each release.

- Extension ID: `nhmmmjgfpiohelgiopgbocaeaknhlpen`
- Update URL: `https://github.com/Krekel81/M365-PIM-Manager/releases/latest/download/updates.xml`

In the Intune admin center, create a configuration profile for **Windows 10 and later** with the **Settings catalog**, and add one of these settings:

- **Microsoft Edge > Extensions > Control which extensions are installed silently**, or for Chrome **Google > Google Chrome > Extensions > Configure the list of force-installed apps and extensions**. Add the ID and the update URL as one value:

  ```text
  nhmmmjgfpiohelgiopgbocaeaknhlpen;https://github.com/Krekel81/M365-PIM-Manager/releases/latest/download/updates.xml
  ```

- **Microsoft Edge > Extensions > Configure extension management settings**, or for Chrome **Google > Google Chrome > Extensions > Extension management settings**, for more control. Paste this as one line:

  ```json
  {"nhmmmjgfpiohelgiopgbocaeaknhlpen":{"installation_mode":"force_installed","update_url":"https://github.com/Krekel81/M365-PIM-Manager/releases/latest/download/updates.xml","override_update_url":true}}
  ```

  Users cannot remove or turn off a force installed extension. With `"normal_installed"` instead, the browser installs it and users can turn it off.

Assign the profile to a pilot group first and check a device there: `edge://policy` (or `chrome://policy`) lists the policy, and `edge://extensions` shows the extension as installed by your organization. Group Policy takes the same values in the settings of the same names, and enrolled Macs take them in a macOS configuration profile.

Good to know:

- Chrome and Edge only install extensions from outside their stores on managed devices. On Windows that means joined to Active Directory or Microsoft Entra ID, and Microsoft's pages differ on the details, so try it on the pilot devices first. Where it does not work, publish the extension as a hidden listing on Edge Add-ons and force install that listing instead.
- A release has another extension ID than a build from source, so settings, favourites and presets do not carry over. Remove a release you loaded unpacked from a device before the policy installs it there, as both have the same ID.
- Browsers check for updates every few hours, so a new release reaches the devices without a change to the policy.
- Browsers download these files without signing in to GitHub, so the repository has to stay public. If it goes private, new devices cannot install the extension and the others stop getting updates.

## First-time tenant setup

The extension signs in with Microsoft's own public client **Microsoft Graph PowerShell** (`14d82eec-204b-4c2f-b7e8-296a70dab67e`), so you do not need an app registration.

Activating roles needs delegated permissions that only an administrator can consent to. A Global Administrator or Privileged Role Administrator grants them once for the whole tenant. Run this in PowerShell and tick **Consent on behalf of your organization** in the prompt:

```powershell
Connect-MgGraph -TenantId "<your-tenant>.onmicrosoft.com" -Scopes `
  "RoleManagement.Read.Directory", "RoleEligibilitySchedule.Read.Directory", `
  "RoleAssignmentSchedule.ReadWrite.Directory", "RoleManagementPolicy.Read.Directory", `
  "PrivilegedEligibilitySchedule.Read.AzureADGroup", "PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup", `
  "RoleManagementPolicy.Read.AzureADGroup"
```

After that, every user can sign in from the extension.

To use an app registration of your own instead, for example one that only assigned users can sign in to: register a single tenant app with the redirect URI `https://login.microsoftonline.com/common/oauth2/nativeclient` under **Mobile and desktop applications**, add the delegated Microsoft Graph permissions above plus `openid`, `profile` and `offline_access`, and grant admin consent. Set **Assignment required** to Yes on its enterprise application and assign the users. In Settings, enter your tenant and, under Advanced, the client id. Then sign out and sign in again.

## Usage

- **Sign in** from the popup. Pick the tenant in Settings first, or leave it on `organizations` to choose at sign-in.
- **Activate** one item with its Activate button, or select several and click **Activate...** (dialog) or **Auto-elevate** (no questions asked).
- **Presets:** create one from your selection in the Presets tab and give it a shortcut slot. Slots 1 to 3 default to `Alt+Shift+1` to `Alt+Shift+3`. Set the other slots at `chrome://extensions/shortcuts`. Shortcuts work while the browser has focus.
- **Templates:** justifications support `{role}`, `{type}`, `{scope}`, `{preset}`, `{date}`, `{time}`, `{user}`, `{upn}` and `{ticket}`.
- **Marker:** set it in Settings, or click Generate for a random one. It is never cut off. If the justification gets too long (PIM allows 500 characters), the text is shortened instead.

## How it works

- Sign-in uses the OAuth 2.0 authorization code flow with PKCE in a small popup window. The popup uses your existing browser session, so single sign-on and Conditional Access apply as usual.
- The refresh token is stored encrypted (AES-GCM with a non-extractable key in IndexedDB). Access tokens stay in memory-backed session storage.
- Microsoft's token endpoint rejects requests that carry an `Origin` header from clients that are not registered as single-page apps. The extension removes that header from its own token requests with a `declarativeNetRequest` session rule.
- Everything runs in the background service worker, so an activation keeps going when the popup closes for a sign-in window.
- The background only answers messages from the extension's own pages. A strict Content Security Policy lets those pages run only the extension's own scripts and connect only to Microsoft sign-in and Microsoft Graph.

## Troubleshooting

- **"Access denied. Admin consent for the PIM permissions may be missing."** Run the consent step above.
- **Requirements show a "?".** Reading PIM policies needs a directory reader role. Without one, the extension learns each requirement from the first activation and remembers it.
- **"Microsoft refused the token request because the browser added an Origin header."** Your browser did not apply the header rule. Create your own app registration instead: a public client with the redirect URI `https://login.microsoftonline.com/common/oauth2/nativeclient` and the same delegated permissions. Enter its client id under Settings, Advanced.
- **Test token refresh** in Settings shows whether silent token renewal works.
- **No notifications show up.** Click **Send test notification** in Settings. If the extension says it was sent but nothing appears, the system is hiding it. On Windows, open Settings, System, Notifications, allow Microsoft Edge (or Google Chrome) and turn off Do not disturb. On macOS, allow the browser under System Settings, Notifications, and check Focus. The Settings page shows the steps for your system.

## Development

```bash
npm run dev                          # Chrome with hot reload
npm run dev:edge                     # Edge with hot reload
npm run check                        # Type check (TypeScript, Svelte and the tests)
npm test                             # All tests
npm run test:watch                   # Tests in watch mode
npx vitest run --project unit        # Background and library tests (Node)
npx vitest run --project ui          # Svelte component tests (jsdom)
npx vitest run tests/policy.test.ts  # One test file
```

The tests run against WXT's fake browser APIs and a stubbed `fetch`, so they need no browser, account or tenant. `tests/` covers the background: activation with step-up and retries, authentication context with a Conditional Access policy that wants a sign-in every time, presets, reactivation, notifications, keyboard commands, alarms, tokens, the encrypted vault, Graph calls, policy parsing, the permissions and security policy in the manifest, and the CRX signing for releases. `tests/ui/` renders the Svelte components in jsdom and uses them the way a person would: clicking, typing, dragging and resizing.

### Releases

A version tag publishes a release. `npm version` updates `package.json`, commits and tags it:

```bash
npm version minor        # or patch, major, or a number such as 1.2.0
git push --follow-tags
```

The Release workflow (`.github/workflows/release.yml`) type checks, tests and builds the tag, signs the build and publishes the zip, the `.crx` and `updates.xml` as a GitHub release. The build is the production build with the public key (`RELEASE_KEY` in `wxt.config.ts`) and the update URL added to its manifest. A second job signs it with the private key from the repository secret `CRX_PRIVATE_KEY`, without installing any packages.

Keep a copy of the private key somewhere safe, such as a password manager. Chrome and Edge only take updates signed with the same key, and a new key means a new extension ID and new policies.

To build and sign a release on your own machine (Node.js 22.18 or later), with the key in a PEM file:

```bash
npm run release -- --key path/to/key.pem   # writes .output/release
```

## License

MIT
