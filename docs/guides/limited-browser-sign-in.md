---
id: limited_browser_sign_in
title: Sign in to an app from an e-reader or older browser
summary:
  Sign in to a Kody package app from a browser that cannot run Kody's page
  JavaScript (e-readers, older Chromium, JavaScript off) with your email and
  password, or with Sign in with another device (short code plus QR code).
category: platform
---

# Sign in to an app from an e-reader or older browser

Use email and password on browsers with older JavaScript; with JavaScript off,
approve sign-in on another device.

## Email and password

Open the app and choose its sign-in link as usual. Kody's sign-in page works as
a plain form: enter your email and password and press **Sign in**. If your
account uses two-factor authentication, enter the code on the next page. Then
choose **Allow** on the app's consent page.

This works on browsers that run older JavaScript, such as e-readers. The page
draws a quick human check with a small script, so if JavaScript is turned off
completely, use **Sign in with another device** instead.

Passkeys and social sign-in (GitHub, Google, and others) need modern JavaScript,
so use your email and password, or the option below.

## Sign in with another device

This option appears whenever you are signing in to an app, whether you used the
app's own sign-in link or its **Open app** link on Kody. It works with
JavaScript off, and it is the way in when the human check does not appear in
your browser.

1. On the sign-in page, choose **Sign in with another device** (the small link
   below the other sign-in options).
2. The browser shows a short code (like `BCDF-GHJK`), a QR code, and the address
   `kody.codes/device`.
3. On a phone or computer where you are signed in to Kody, scan the QR code or
   open the address and enter the code.
4. Check that the code matches and that the browser shown is yours, then choose
   **Allow** on the app's consent page. When starting from **Open app**, the
   code page can appear before the app and callback are checked; the
   [consent handler](../../packages/worker/src/app/package-app-oauth-authorize.ts)
   checks both before it accepts approval.
5. The first browser checks back every few seconds and opens the app, signed in.
   You can also press **Check now**.

Codes expire after 10 minutes and work once. If you did not start the sign-in
yourself, choose **Cancel** on the other device. Nothing is shared.

You can review or revoke apps you allowed in Account, Connected apps.
