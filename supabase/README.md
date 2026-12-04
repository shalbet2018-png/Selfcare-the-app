# Selfcare backend (Supabase)

Until these steps are done, the app runs on built-in demo data, the same as before. Once the two keys are in `.env.local`, it switches to real accounts and listings.

## What works now

- **Sign in with email.** Selfcare emails a 6-digit code. New emails get an account automatically.
- **Businesses register for real.** They pick a name, main service, area and travel radius, and upload their verification documents to private storage. Then they submit for review.
- **Services and prices** are saved to the database.
- **Online status and payout schedule** are saved too.
- **Clients only see approved providers** in Home, Search and provider pages. A provider needs at least one service to show up.

- **Bookings** go to the business as requests. The business accepts or declines on its dashboard, then marks itself on the way, arrived and done; the client sees each step live and can cancel. Prices and fees are worked out by the database, never sent by the app.
- **M-Pesa payments.** When the business accepts, the client's phone gets an M-Pesa prompt (STK push) for the total. The client can retry or check from their booking page. Safaricom's report is double-checked with Safaricom before a booking is marked paid. A paid booking that is cancelled shows the refund due (all of it, less the late cancellation fee); refunds and business payouts are done by hand for now. Card and PayPal are hidden until they are connected.

## One-time setup (about 10 minutes)

1. **Create the project.** Sign up at [supabase.com](https://supabase.com) and create a new project. The free plan is fine. Pick the region closest to Nairobi, for example `eu-west` or `eu-central`.
2. **Create the tables and rules.** In the dashboard, open **SQL Editor**, then **New query**. Paste all of [`schema.sql`](schema.sql) and click **Run**. Then do the same with [`bookings.sql`](bookings.sql), then [`payments.sql`](payments.sql). All are safe to run again after edits.
3. **Connect an email sender.** Supabase locks the email templates until you use your own sender (SMTP). We use [Resend](https://resend.com):
   - In Resend, create an API key with **Sending access**.
   - In Supabase, open **Authentication**, then **Emails**, then **SMTP Settings**, and turn on custom SMTP. Host `smtp.resend.com`, port `465`, username `resend`, password: the Resend key. Sender name `Selfcare`.
   - Sender email: an address on a domain you have verified in Resend. Without a verified domain, use `onboarding@resend.dev`; Resend then only delivers to your own Resend account's email, which is fine for testing but not for customers.
4. **Make the sign-in emails contain the code.** Open **Authentication**, then **Emails**, then **Templates**, and edit **both** of these (click **Source** to edit the body):
   - **Confirm sign up**: sent the first time an email address signs in.
   - **Magic link or OTP**: sent every time after that.

   Set the subject to `Your Selfcare code` and the body to something like:

   ```html
   <h2>Your Selfcare code</h2>
   <p>Enter this code in the app: <strong>{{ .Token }}</strong></p>
   <p>It expires in 1 hour. If you did not ask for it, ignore this email.</p>
   ```

   Without `{{ .Token }}` the email only has a link, and the app needs the code.
5. **Deploy the delete-account function.** In the dashboard, open **Edge Functions**, then **Deploy a new function**, then **Via Editor**. Name it `delete-account`, paste [`functions/delete-account/index.ts`](functions/delete-account/index.ts), turn **off** "Verify JWT" (the function checks the sign-in itself, and the web app needs this to reach it), and deploy. It uses the project's secret key, which Supabase provides to functions automatically; nothing to paste.
   Deploy `mpesa-pay` and `mpesa-callback` the same way, each with **Verify JWT** off (Safaricom cannot sign in, and `mpesa-pay` checks the sign-in itself). Both use [`functions/_shared/mpesa.ts`](functions/_shared/mpesa.ts), so deploy with the Supabase CLI or include that file.
6. **Connect M-Pesa (Daraja).** On [developer.safaricom.co.ke](https://developer.safaricom.co.ke), open **My Apps** and create an app with **Lipa na M-Pesa Sandbox** ticked. In Supabase, open **Edge Functions**, then **Secrets**, and add:
   - `MPESA_CONSUMER_KEY` and `MPESA_CONSUMER_SECRET`: the app's Consumer Key and Consumer Secret.

   That is enough for the sandbox, where every prompt asks for KES 1 whatever the booking costs. To go live, once Safaricom has given you a Paybill (or Till) and a Lipa na M-Pesa Online passkey, also add `MPESA_ENV` = `production`, `MPESA_SHORTCODE` (the Paybill, or the Till's store number), `MPESA_PASSKEY`, and for a Till, `MPESA_TILL`, and replace the consumer key and secret with the production app's.
7. **Connect the app.** Open **Project Settings**, then **API Keys**. Copy `.env.example` to `.env.local` in the app folder and fill in:
   - `EXPO_PUBLIC_SUPABASE_URL`: the project URL
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: the **publishable** key, starting `sb_publishable_`. Never put the secret key in the app.
8. **Restart the dev server** (`npx expo start`) so it picks up the new values.

### Email limits

Supabase's built-in email sender is only for testing. It sends a handful of emails per hour. Before real users arrive, add your own email sender under **Authentication**, then **Emails**, then **SMTP settings**. Resend, Brevo or SendGrid all work, and each has a free tier.

## Approving a provider

Selfcare team members review businesses in the app: **Profile**, then **Review businesses** (the card only shows for admins), or go to `/admin`. Open a business to see its documents and services, then **Approve** it or **Send back with this note**. The owner sees the note on their registration page and can resubmit; documents already uploaded do not need uploading again.

### Making someone an admin

Admins can only be made from the dashboard, never from the app. After the person has signed in to the app once, open the **SQL Editor** and run:

```sql
update public.profiles set role = 'admin'
where id = (select id from auth.users where email = 'teammate@example.com');
```

Change `'admin'` to `'client'` to remove it again. Documents are also in **Storage**, in the **provider-documents** bucket, in a folder named after the owner's user id.

## Web and app-store builds

The GitHub Actions builds (Android, Windows and the web app on GitHub Pages) connect to Supabase when the repository has two secrets with the same names and values as `.env.local`: `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Add them on GitHub under **Settings**, then **Secrets and variables**, then **Actions**, then **New repository secret**. Without them the builds run on demo data. Both values end up inside the app anyway (they are public by design); never add the Supabase secret key.

## Moving to your own domain

The examples use `selfcare.co.ke` for the domain and `app.selfcare.co.ke` for the web app; use your own. Nothing in the app's code changes. The edge functions accept calls from any web address, and the M-Pesa callback uses the Supabase address, not yours.

1. **Buy the domain** from any registrar (for `.co.ke`, a KENIC-accredited one). You need access to its **DNS settings**.
2. **Web app on GitHub Pages.**
   - At the registrar, add a DNS record: type `CNAME`, name `app`, value `shalbet2018-png.github.io`.
   - On GitHub, open the repository's **Settings**, then **Secrets and variables**, then **Actions**, then the **Variables** tab, then **New repository variable**. Name `PAGES_DOMAIN`, value `app.selfcare.co.ke`. It is a variable, not a secret.
   - Open **Settings**, then **Pages**. Under **Custom domain**, type `app.selfcare.co.ke` and click **Save**. When the DNS check passes (minutes to a few hours), tick **Enforce HTTPS**.
   - Open **Actions**, then **Publish web app (GitHub Pages)**, then **Run workflow**. The new build is served at the domain root, and download links in new releases point to it. The old `github.io` address redirects to the new one.
3. **Sign-in emails from your domain (Resend).**
   - In Resend, open **Domains**, then **Add domain**. Enter `selfcare.co.ke` (or a subdomain like `mail.selfcare.co.ke`) and pick the region closest to Kenya.
   - Resend lists a few DNS records (`MX`, `TXT` for SPF and DKIM). Add each at the registrar exactly as shown, then click **Verify DNS Records**. Wait until it says **Verified**.
   - In Supabase, open **Authentication**, then **Emails**, then **SMTP Settings**. Change **Sender email** to an address on the verified domain, for example `no-reply@selfcare.co.ke`, and **Save**. Codes now reach every customer, not only your own inbox.
4. **Tell Supabase the new address.** Open **Authentication**, then **URL Configuration**.
   - **Site URL**: `https://app.selfcare.co.ke`. Emails that contain a link (for example, an email change) send people there.
   - **Redirect URLs**: click **Add URL** and add `https://app.selfcare.co.ke/**`. Keep the old `github.io` one until you have checked everything works.
5. **Check it.** Open `https://app.selfcare.co.ke`, sign in with an email address that is not yours, and check the code arrives (look in spam too). In Resend's **Emails** page you can see each email's delivery.
6. **Update the links** in the main `README.md` (the iPhone and iPad web app link) to the new address.
