# Phone relay

A self-hosted server can't send a push to the Pocket Secretary app: the app's
push credentials belong to Pocket Secretary's Firebase project and can't be
handed out. This relay runs in that project and forwards a content-free
"N items are waiting" to a phone. The phone then reads the items from its own
server.

What the relay keeps, per phone: a random device id, a SHA-256 hash of the
device's secret, its FCM token, its language (`en` or `es`), and ping
timestamps and counts. Nothing about the business, its customers or the
server's address.

## API

All bodies are JSON. Errors answer `{"error": "<code>"}`.

| Call | Body | Answer |
| --- | --- | --- |
| `POST /v1/register` | `{token, lang?}` | `201 {device_id, secret}`; `400 token_rejected` if FCM refuses the token; 20 an hour per address |
| `POST /v1/update` | `{device_id, secret, token?, lang?}` | `204`; send it when the FCM token rotates |
| `POST /v1/ping` | `{device_id, secret, count}` | `202`; `429 too_soon` inside a minute of the last; `429 daily_cap` after 100 a day; `410 device_gone` once FCM says the app is gone |
| `POST /v1/revoke` | `{device_id, secret}` | `204` |
| `GET /v1/health` | | `200 {"ok": true}` |

A wrong secret and an unknown device both answer `401 unauthorized`.

The phone registers, then stores the id and secret in its `devices` row on its
own server; `private.ping_phones()` pings with them. The notification posts on
the app's `attention` channel, replacing the last one, with data
`{kind: "attention", count}`.

## Deploy

It deploys to the `pocket-secretary-9f37d` Firebase project as its own
codebase, so it never touches the app's other functions:

```
npm install
npm test
npx firebase deploy --only functions:relay
```

The URL is `https://us-central1-pocket-secretary-9f37d.cloudfunctions.net/relay`,
the default `relay_url` a server's migrations set. Delivery outcomes are in the
function's logs (`ping` entries, `outcome` field).
