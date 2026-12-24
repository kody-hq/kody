---
id: provider_zoom
title: Connect Zoom
summary:
  Connect your own Zoom account to a Kody app, check scheduled meetings,
  troubleshoot missing meetings and remove access in Zoom and Kody.
category: provider
provider: Zoom
lastVerified: 2026-12
unadvertised: true
---

# Connect Zoom

Use this connection to see meetings you host in a Kody app. You need a Kody
account and a Zoom account. These steps apply when **Zoom** appears in your
connection picker. During review, access is limited. If the option is missing,
[contact Kody support](https://kody.codes/support) to check availability. You do
not need a Zoom developer account.

## Connect your account

1. Sign in to Kody and open
   [Connect an account](https://kody.codes/connect/oauth). Choose the workspace
   where you use the app.
2. Select **Zoom**. If you already connected Zoom, choose the account you want
   to reconnect.
3. Continue to Zoom. Check the email address and review the request to list your
   meetings. Leave shared access off. If your organization requires approval,
   ask your Zoom administrator to approve Kody.
4. Choose **Allow** on Zoom and wait for Kody to confirm the connection.

## Check your schedule

Open the Kody app that requested Zoom access. Choose your Zoom connection if
asked and run the saved package's meeting lookup. Compare a meeting's topic and
start time with **Meetings → Upcoming** in Zoom.

An empty list can be correct. Meetings another person hosts may appear on your
calendar without appearing in your own Zoom schedule. Check the account, date
and time zone. If the authorization has expired, reconnect through
[Integrations](https://kody.codes/account/integrations) and try again.

## What the app can access

The Zoom permission `meeting:read:list_meetings` lets the package list meetings
for your account. Zoom may return a topic, time, duration and private join link.
This connection requests no editing, recording, chat or administrator
permissions.

Kody stores the authorization tokens encrypted. A saved package can display
meeting details, save them or return them to a connected client. Review the
package and its sharing settings before granting access. Keep join links
private. See [Kody's privacy policy](https://kody.codes/privacy) for storage,
retention and deletion options.

## Remove access

1. Sign in to the [Zoom App Marketplace](https://marketplace.zoom.us/). Open
   **Manage → Added Apps**, find **Kody**, choose **Remove** and confirm. This
   revokes the authorization in Zoom.
2. Open [Integrations](https://kody.codes/account/integrations). Use the
   workspace switcher to select the Kody workspace where you connected Zoom.
   Select Zoom and the connected account. Choose **Disconnect**, then **Confirm
   disconnect**. This removes the saved connection and its tokens from Kody.
3. Stop or update scheduled jobs that use this connection. Delete any saved
   copies of meeting details separately. Removing the connection leaves the
   original meetings in Zoom.

For help, [contact Kody support](https://kody.codes/support). Include the step
that failed and the approximate time. Omit meeting links, access tokens and
authorization URLs.
