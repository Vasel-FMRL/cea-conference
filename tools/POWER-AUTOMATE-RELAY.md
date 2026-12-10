# Sending form emails from the USF mailbox (Power Automate relay)

The Google Apps Script still saves files to Drive and logs to the Sheet. When the
`RELAY_KEY` script property is set, it does not email anyone directly. It sends one
hand-off email to `vaselbehagh@usf.edu` with subject `[CEA-RELAY] <id>`, attaching
`relay.json` first and the paper second, if there is one. A Power Automate flow in that
mailbox sends the committee email and the author confirmation from the USF address,
then deletes the hand-off. It uses standard Outlook connectors only, so no Premium license is needed.

## Flow: "CEA form relay" (make.powerautomate.com, USF account)

1. **Create → Automated cloud flow.** Trigger: *Office 365 Outlook – When a new email arrives (V3)*.
   - Folder: Inbox. From: `vaselbehagh.cea@gmail.com`. Subject Filter: `[CEA-RELAY]`.
   - Include Attachments: Yes. Only with Attachments: Yes.
2. **Compose**, renamed `Relay`. Inputs (expression):
   `json(base64ToString(first(triggerOutputs()?['body/attachments'])?['contentBytes']))`
3. **Condition:** `outputs('Relay')?['key']` *is equal to* the key that `enableRelay()` logged.
   Leave the **False** branch empty. A bad key leaves the message in the inbox and sends nothing.
4. In the **True** branch:
   1. **Select** (Data Operation). From: `skip(triggerOutputs()?['body/attachments'],1)`.
      Map: `Name` → `item()?['name']`, `ContentBytes` → `item()?['contentBytes']`.
   2. **Send an email (V2)**, committee copy. To: `outputs('Relay')?['committeeTo']`.
      Subject: `outputs('Relay')?['committeeSubject']`. Body: `outputs('Relay')?['committeeHtml']`.
      Reply To: `outputs('Relay')?['committeeReplyTo']`. Attachments: switch to array input, `body('Select')`.
   3. **Send an email (V2)**, author confirmation. To: `outputs('Relay')?['authorTo']`.
      Subject: `outputs('Relay')?['authorSubject']`. Body: `outputs('Relay')?['authorHtml']`.
      Reply To: `outputs('Relay')?['authorReplyTo']`.
   4. **Delete email (V2).** Message Id: `triggerOutputs()?['body/id']`.

## Turning it on and off

The relay is on when a key exists. The key comes from the `RELAY_KEY` script property, or from a
`relay-key.js` file (`var RELAY_KEY_LOCAL = '...';`). That file sits only in the clasp folder on
Ahmad's PC and is never committed. Delete the file and push again to switch the relay off.

Apps Script editor helpers:

- `enableRelay()` creates the key, logs it, and switches the relay on. Paste the key into the Condition.
- `testRelay()` sends a test hand-off. Both test emails should arrive in the USF inbox from the USF address.
- `disableRelay()` switches back to sending directly from Gmail.

No redeploy of the web app is needed to switch on or off. The key lives in Script Properties, never in this repository.
