# Protected browser transfers

The native-extension route transfers cookie sessions between Brave, Brave Beta,
Chrome, Edge, Arc, Vivaldi, Opera, and Comet. Both endpoints must run Chromium 130+
and the current Browser Cookie Bridge extension. This is a local route; it does
not attach credential bundles to an agent or upload them to a cloud service.

## Use it

Run setup once after upgrading, then reload the extension in each selected browser:

```sh
browser-cookie-bridge setup --no-schedule
browser-cookie-bridge preferences --source brave --target chrome --cookies on --history off
browser-cookie-bridge secure-sync --dry-run --domains example.com,app.example.com
browser-cookie-bridge secure-sync --domains example.com,app.example.com
```

The app's **Preview** button performs the same no-write compatibility check for
browser-to-browser selections. It uses the saved data choices and the current
profile's default store. CLI domain/store flags apply to that invocation only;
they are not saved for later UI or scheduled transfers.

Install the generated extension in exactly one selected profile per browser.
This version does not discover or pair several profiles of the same browser.
`--source-store ID` and `--target-store ID` select stores available to those
extension contexts; they do not select a different browser profile. Source store
IDs are never copied to the destination implicitly.
Preview and import both check that the selected destination store is available.
If the browser cannot confirm it, the transfer stops before writing cookies or history.

An empty domain option is rejected. Omitting `--domains` includes all cookies
readable by the source extension. Domain matching includes the named host and its
subdomains; it does not match unrelated suffixes. Source cookie queries and history
filtering apply the scope before encryption, and the destination checks it again.

## What is protected

1. The source obtains cookies through `chrome.cookies`, within the extension's
   granted browser permissions. It does not read or decrypt browser databases.
2. Web Crypto encrypts the complete payload with AES-256-GCM, a fresh 96-bit IV,
   and a 128-bit tag. Authenticated additional data binds the protocol version,
   transfer ID, source, and destination.
3. The relay receives only the encrypted envelope. The 256-bit channel key is
   separate from the broker authentication token and never sent in HTTP requests,
   receipts, or error messages. Setup stores it in the user-only configuration
   and generated extension configurations on this Mac.
4. The destination decrypts in its extension worker, validates the entire cookie
   batch, and calls the browser's native cookie API. No browser database rows are
   edited by this route. The browser controls its own persistent storage.
5. The receipt contains counts and fixed reason codes. A cookie is counted as
   imported only when the native API returns the requested value and attributes.
   This is API-result verification, not an independent disk-encryption test.

This protects the payload on the local relay path. It does not protect against
software that controls the user's account or can read/modify the generated
extension configurations. JavaScript memory copies are not guaranteed to be
erased. Native API use does not certify encryption at rest on every browser or OS.

Protocol v1 extensions cannot transfer through the v2 relay. Reload both extensions
after setup; there is no plaintext fallback. Cancellation, failure, completion,
or timeout closes the relay and releases its envelope.
The destination checks that the same transfer is still active before each native
cookie/history write. Cancellation stops subsequent writes at the next check;
an already-started native call may finish, and earlier writes are not rolled back.

## Compatibility and completion

The source explicitly queries ordinary and partitioned cookies. The planner
preserves host-only scope, path, Secure, HttpOnly, explicit SameSite, session versus
persistent lifetime, and supported partition metadata. Unknown attributes and
unsupported isolation semantics stop the batch before any cookie or history write.
Expired and out-of-scope records are counted separately.

`--dry-run` performs no cookie/history writes. It still reads selected source data
and sends an encrypted payload to the selected destination to check compatibility.
It cannot prove a future import will succeed: permissions and site state can change.
An actual import is not transactional; native API failures can leave a partial
import. The receipt and final summary distinguish that result from full success.

```sh
browser-cookie-bridge capabilities
browser-cookie-bridge capabilities --source brave --target kimi
```

The registry describes implemented integrations; it does not probe installed apps
or claim that an endpoint has passed a live transfer check.

| Endpoint | Protected native route in this version |
| --- | --- |
| The eight Chromium channels above | Extension-to-extension, both directions; distinct browser IDs |
| Kimi Code Desktop's built-in browser | Requires an app-side native importer; not integrated |
| Codex / Cursor direct import | Existing database route excluded from `secure-sync` |
| Grok Bot bundle | Existing embedded-key bundle excluded from `secure-sync` |
| Browserless Cloud | Separate consented integration; outside this local route |
| Firefox | Native extension API exists; this app has no Firefox adapter yet |
| Safari / other embedded browsers | No integrated importer; no inferred Electron/WebKit compatibility |

## Kimi and future embedded integrations

Kimi documents WebBridge for using an existing real-browser sign-in. Its built-in
browser is a separate integration. An installed app must expose or implement a
user-approved importer; a generic Electron API is not an external control API for
arbitrary installed applications.

A native importer should select the app's actual browser session, preserve its
trust boundaries, show the profile scope, and write through the app's supported
cookie API. Current Electron cookie-set documentation does not expose partition-key
import, so partitioned records must remain unsupported until the app offers a
verified representation. Changing or dropping those attributes is not a fallback.

Kimi's published contribution process accepts external feature work only by
maintainer invitation. Browser Cookie Bridge therefore reports the missing native
integration instead of claiming that an unimplemented importer already works.

## Sources

- [Chrome cookies API](https://developer.chrome.com/docs/extensions/reference/api/cookies)
- [Web Crypto encryption](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt)
- [Firefox cookie API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/cookies/set)
- [Electron Cookies API](https://www.electronjs.org/docs/latest/api/cookies)
- [Kimi built-in browser](https://www.kimi.com/code/docs/en/kimi-code-desktop/built-in-browser.html)
- [Kimi contribution process](https://github.com/MoonshotAI/kimi-code/blob/25bb7ed9a53562fe45cf722b91e65fb97603a55d/CONTRIBUTING.md)
