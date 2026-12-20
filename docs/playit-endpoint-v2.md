# Endpoint reservation inventory v2

Keep the existing [v1 contract](SPEC.md#endpoint-reservation-inventory-v1), including its parser rules, assigned ports and route revision. A v2 inventory represents operator-prepared Direct and Playit ingress slots. A v2 reader may inspect existing assignments. Enable the [gated writer](provisioning.md) only after all route and provisioning consumers support the form. The operator prepares the Playit agent, secret and tunnel origins separately from reservation processing.

## Inventory shape

Store the same `reservations.json` key in the precreated `astro-route-reservations` ConfigMap. A v2 object has integer `version: 2` and an array `slots`. Each slot retains all v1 fields and adds the fields below. Require JSON objects, reject unknown or duplicated fields, and omit optional `owner` and `tunnelId` keys when absent. Preserve v1 owner shapes and ownership conflicts. No Playit credentials belong in this object.

| New field | Contract |
| --- | --- |
| `ingress` | String `direct` or `playit`. Both require a unique public `(ipv4, port)` and a unique `listenerPort` across the inventory. |
| `tunnelId` | Required for `playit`. A canonical lowercase, hyphenated, nonnil UUID unique across Playit slots. Omit for `direct`. |
| `originService` | Approved Service in `astro-router`. The name has 1–63 ASCII characters, starts with a lowercase letter, ends in a letter or digit, and contains only lowercase letters, digits and internal hyphens. |
| `originServicePort` | UDP port on `originService`. Each `(originService, originServicePort)` is unique. The installed Service targets this slot's `listenerPort`. |
| `gamePodPort` | UDP port in the selected game Pod. The game's named `game` port and `Engine.ini` setting must agree. v2 uses the same value as the external `port`. |
| `advertisedPort` | PlayFab UDP port. Exactly `port`, with `advertisedIpv4` equal to `ipv4`. |

Every port is an integer from 1 to 65535. Use canonical dotted decimal IPv4 and reject unspecified, multicast and limited broadcast addresses. The public IP can occur in more than one slot when the UDP port is distinct. For `direct`, use public and Pod UDP `8777` and keep the existing direct legacy `gameServicePort` at `8777`.

For `playit`, use the same UDP port for `port`, `originServicePort`, `listenerPort`, `gameServicePort`, `gamePodPort` and `advertisedPort`, including when the owner is `legacy`. The assigned public port must be available as a relay listener alongside any direct slots. Bootstrap the Pod with the same port in `Engine.ini` and the assigned public IPv4 in `AstroServerSettings.ini` before the game starts. Verify the configured tunnel belongs to the approved agent and its dashboard origin matches the intended Service address and port. Treat operator or provider evidence separately from the relay's installed state.

Keep `id`, owner `serverId`, and registration owner UID unique across their respective sets. Use the existing server ID syntax for `id` and `serverId`.

The [v2 fixture](../scripts/k3s/fixtures/reservations-v2.json) retains the two static Direct registrations. It uses the same documentation IPv4 for a Playit registration on UDP `35769` and a free slot on UDP `35770`. Use this sample for parser, revision and cross-service tests. It is outside deployed overlays.

## Route revision

For a registration owner, use the following UTF-8 fields in order. Separate fields with one LF and omit the terminal LF. Use unsigned decimal ports and an empty field for the `direct` tunnel ID. Prefix the lowercase SHA-256 digest with `sha256:`. Bind the result to the registration and expected owner. Do not derive a v2 revision for a v1 slot.

```text
v2
owner.uid
owner.serverId
id
ingress
tunnelId or empty field
originService
originServicePort
ipv4
port
listenerPort
gameServicePort
gamePodPort
advertisedIpv4
advertisedPort
```

The [fixture](../scripts/k3s/fixtures/reservations-v2.json) registration in `slot-03` yields `sha256:58996174fa49988129b2eea84abb7183d2a5d6d31a5da8612d04ed2473145c8a`.

## Rollout boundary

Deploy compatible readers before switching storage. The existing writer may allocate v1 slots. A reader of v2 may return a matching existing assignment. Until activation the v2 reader treats unowned slots as unavailable. The enabled writer selects only approved Playit slots, preserving all previous bindings. The endpoint status schema accepts nonzero UDP ports so readers can represent a Playit assignment without changing request or authorization shapes. Router installed state requires validation of Kubernetes resources and authenticated relay acknowledgements. Public UDP, PlayFab registration and Steam join require separate verification.

Before enabling allocation, agree on and test an inventory migration that protects existing assignments and in-flight operations. Pause writers, validate the new shape and owner bindings, install and confirm the expected route revisions, and only then resume a compatible writer. Preserve PVCs and slot ownership on failures. Existing installations can continue to use v1 without migration.
