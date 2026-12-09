# Fix Android Google sign-in return

## Goal
Make Google sign-in return from Chrome to the NjikoTrade Android app, establish the session once, persist it, and open the main feed.

## Changes
- Keep Lovable-managed Google OAuth; do not call Google OAuth directly through the database client.
- Keep the approved HTTPS bridge callback at `https://njikotrade.com/auth/native-callback`, because Lovable Cloud cannot use the custom app scheme as the managed OAuth redirect.
- Replace the custom Java token consumer with one Capacitor `appUrlOpen` listener plus cold-start `getLaunchUrl` handling.
- Parse either access/refresh tokens or an authorization code from `com.njikotrade.app://auth-callback`, establish and verify the session, persist it to native storage, then open the main feed.
- Keep the Android intent filter for the `com.njikotrade.app://auth-callback` scheme.
- Update the project setup notes with the exact HTTPS redirect URL to allow and the required Android sync/rebuild steps.

## Validation
- Confirm the web bridge builds a package-targeted Android deep link.
- Confirm the native listener handles warm and cold app launches without duplicate session consumption.
- Check the app build and callback pages, then test the visible flow in a browser where possible.
