# PARTYOS_DETAIL – Party Outstanding Dashboard

A dashboard for the Google Sheet **Vercel PARTYOS_DETAIL**.

- Tab **Data**: the bills. The dashboard reads it live (cache: 60 seconds).
- Tab **Remarks**: the remarks. The dashboard reads and writes it.

## What the dashboard shows

- Overdue, net outstanding, not yet due, over 60 days, critical (red rule), credits.
- Charts: overdue by age, top 10 parties, overdue by agent. Select a bar to filter.
- Party list: search, filter by agent, state and city, Local or Outstation, follow-up due.
- Party panel: bills, contact buttons (call, WhatsApp, e-mail), remark history, add remark.
- Export of the filtered list to CSV. Dark and light theme.

Rules (same as the Apps Script report):

- Overdue = balance above 0 and due date before today (India time).
- Local = agent `UPENDRA SINGH`. All other agents = Outstation. Change `LOCAL_AGENT` in `public/app.js`.
- Red = Doc/Ref has `TD` or `DIS` and Days ≥ 30, or Days ≥ 60.

## Set-up

### 1. Share the sheet
Share the sheet as **Anyone with the link – Viewer**. The server reads the tabs through the public link.

### 2. Save remarks in the Remarks tab (once)
Vercel cannot write to a sheet by itself. Use a small Apps Script web app:

1. In the sheet: **Extensions > Apps Script**. Add a file and paste `apps-script/Remarks.gs`.
2. **Project Settings > Script properties**: add `REMARKS_SECRET` with a long random text.
3. **Deploy > New deployment > Web app**. Execute as **Me**. Who has access: **Anyone**. Copy the web app URL.
4. In Vercel (project > Settings > Environment Variables) add:
   - `REMARKS_WEBHOOK_URL` = the web app URL
   - `REMARKS_SECRET` = the same secret
5. Redeploy.

Until this is done, a remark is saved in the browser only (a yellow banner shows this).

### Environment variables

| Name | Needed | Use |
|---|---|---|
| `REMARKS_WEBHOOK_URL` | for saving remarks | Apps Script web app URL |
| `REMARKS_SECRET` | for saving remarks | Same value as the script property |
| `SHEET_ID` | no | Another sheet. Default: the PARTYOS_DETAIL sheet |

## Remarks tab columns

`Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted`

Each remark is a new row. The newest row for a party is the "latest remark". A remark with an empty Doc No is for the whole account.

## Local test

```bash
vercel dev
```

## Edit and delete

Each remark in the party panel has **Edit** and **Delete** buttons.
- Edit changes the status, the remark and the follow-up date. The tab column `Edited` shows when and by whom.
- Delete does not remove the row. It writes the time in the column `Deleted`. The dashboard hides the remark. To restore it, clear that cell.

After you change `apps-script/Remarks.gs`, deploy a new version: **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The web app URL stays the same.

## WhatsApp reminders

Numbers come from the tab **Whatsapp**: `Party | Whatsapp 1 … Whatsapp 10`. The party name must be the same as the Account name in Data. If a party is not in that tab, the dashboard uses the mobile or phone from Data.

- **Party panel:** one button for each number (1 to 10). A button opens WhatsApp Web with the reminder. **WhatsApp all** sends to all numbers of the party, one by one.
- **Main list:** select parties with the check boxes, then press **WhatsApp selected**. The message goes to all numbers of each selected party. Only parties with an overdue amount and a number can be selected.
- Bulk sending needs the Chrome extension in `extension/` (version 2.4, also at `/wa-extension.zip`). Install it in `chrome://extensions` (Developer mode > Load unpacked), then reload the dashboard. WhatsApp Web must be logged in. Press **Start sending** in the WhatsApp tab. The extension sends at most 100 messages in one run, with a pause of 10 to 25 seconds between messages.

## Notifications at 10:00 and 16:00 (India time)

- Two Vercel timers call `/api/notify` at about 10:00 and 16:00 India time (Hobby plan: it can be late by up to one hour).
- The function finds red-days parties and removes parties that got a remark today. If any party is left, it sends one push message to every saved device. If none is left, it sends nothing.
- Each user turns it on once per device: bell button, then "Turn on desktop notifications".
- Saved devices are kept in a private Vercel Blob store (`partyos-push`).
- Env vars: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CRON_SECRET`, and `BLOB_READ_WRITE_TOKEN` (made by the Blob store).
- Check without sending: call `/api/notify?dry=1` with the header `Authorization: Bearer <CRON_SECRET>`.


## WhatsApp names and numbers

Tab `Whatsapp`: `Party | Name 1 | Whatsapp 1 | Name 2 | Whatsapp 2 | ...` (up to 10 pairs). The dashboard reads the names and numbers from this tab.

Users can add, edit and remove names and numbers in the party panel (**Edit names and numbers**). The dashboard writes the change to the same tab through the Apps Script web app.

To turn this on, update the Apps Script once:

1. Copy the new `apps-script/Remarks.gs` into the Apps Script project (replace the old code).
2. Deploy > Manage deployments > edit the web app > Version: **New version** > Deploy. The web app URL stays the same.

## Sales and accounts remarks

- Tab `Sales Remarks` (old name `Remarks` also works): remarks of the sales team. Column L `Assigned to` holds the accounts person that sales asked to check the party, and column M `Assigned at` the time the person was named (set in a new remark or when a remark is edited).
- Tab `Accounts Remarks`: remarks of the accounts team (same columns A-K).
- The role list at the top of the page (Admin, Sales (Trisha), Accounts (Sanika, Namita, Anisha)) is kept in the browser. It sets the name on each remark and shows the matching form. It is not a secure login.
- After you change `apps-script/Remarks.gs`, deploy the web app again with **New version** (see the WhatsApp section).

## Email

- Phone numbers in the party panel come from the Data columns Phone, Mobile and C.Person (S, T, U). Emails come from Email and "MSME No" (V, W). A value in W is used only when it has an "@".
- **Write reminder email** (party panel) opens a window with a draft. You can edit it, then **Send now**, **Open in Gmail** or **Open in mail app**.
- Select parties in the list, then **Email selected (N)** sends one email per party, one by one (maximum 100 per run). The window shows a preview and the number of emails left today.
- Emails are sent from the Google account that owns the Apps Script. Each email is written in the tab `Email Log`. The server only sends to the addresses of that party in the Data tab.
- Update the Apps Script (`apps-script/Remarks.gs`, version 6). Run the function `authorize` once and click Allow and deploy a **New version**. Google asks once to allow "Send email as you". Check: `/api/remarks?check=1` must show version 6.

## Statement PDF

`/api/statement?party=NAME` makes the outstanding report of one party as a PDF (same layout as the accounts software report). The company header is in `api/_statement.js` (`COMPANY`). The bank line comes from the Vercel variable `STATEMENT_BANK` (it is not kept in the code). The party panel has **Open statement (PDF)**. Emails attach this PDF.

## WhatsApp message and PDF

The WhatsApp message is short (amount, number of bills, oldest days, a request to pay). With extension version 2.4 the extension opens each chat, attaches the statement PDF of the party and sends the message as the caption of the PDF. With an older extension, or when you use the plain link, only the text is sent, with the three oldest bills in it.
If the PDF cannot be attached, that message is marked as failed and **nothing is sent** for that number.

### Without the extension

A click on a number chip saves the statement PDF in the Google Drive folder `Party statements` (through the Apps Script, version 5) and opens WhatsApp Web with the short message and the link. Anyone with the link can open the PDF. Files are moved to the trash after 7 days. The first time, Google asks to allow Drive access to the script. A web page cannot attach a file in WhatsApp Web by itself; for the file as an attachment, use the extension 2.4.

## Popups by role

Each device that turns on notifications is saved with the role chosen at the top of the page. A device with no role gets no popups.

- **Sales and Admin:** at 10:00 and 16:00 they get the follow-up list: parties with red days (TD / DIS bill 30+ days, other bill 60+ days) or a follow-up that is due, without a remark today.
- **Accounts (Namita, Sanika, Anisha):** a popup at once when a sales remark names that person in "Send to accounts", and at 10:00 and 16:00 the list of parties that still wait for that person. A party leaves the list after that person adds an accounts remark.
- The same lists show in the bell of the page.
- `/api/notify?dry=1` (with the CRON_SECRET) shows the message of each role without sending.

## Phone and install

- One **Install app** button in the header. It shows when the browser can install the app (computer or Android), and on an iPhone, where it shows the steps (Safari, Share, Add to Home Screen). The installed app on a computer opens once in a bigger window.
- On a phone (width up to 700 px) the page has a short header and two figures per row. On a touch device the party list shows as cards with a sort box, a full-screen filter sheet (button **Filters** at the bottom right) and fields of 44 px height.

## Statement viewer

The **PDF** button in the list and **Open statement (PDF)** in the party panel open `statement.html?party=NAME`. It shows the statement PDF with these buttons: **Share** (the share window of the phone or of Windows, with the PDF file; only where the browser can share files), **WhatsApp** and **Email** (a message with a Drive link, made through the Apps Script, version 5 or newer), **Copy link**, **Download**, **Print** and **Back**. The link buttons need a role chosen on the dashboard.

On phones (and in browsers with no PDF viewer inside a page), the statement viewer draws the pages with **pdf.js** (Mozilla, Apache 2.0 licence, files in `public/vendor/pdfjs/`). On a computer the viewer of the browser is used.

## ZIP of statement PDFs

The button **Download PDFs (ZIP)** (left filter panel, under Agent, State and City) makes one ZIP file with the statement PDF of every party in the current list. All filters count, so you can choose Agent, State, City, or any other filter first. The page asks for the PDFs 5 at a time and makes the ZIP in the browser (keep the page open). A second click stops the run. A party without a statement is named in `_not_made.txt` inside the ZIP.

## Agent report PDF

The button under **Download PDFs (ZIP)** has two modes:
- **An agent is selected:** one PDF with all parties of that agent, in the layout of the accounts software: agent name on each page, each party with contact block and bills, `Total (INR)` for each party, then `SUB TOTAL` and `GRAND TOTAL`. Address: `/api/agent-statement?agent=NAME`.
- **No agent is selected:** one PDF for each agent, and one PDF with all agents (`agent=__all`, with a `SUB TOTAL` for each agent and one `GRAND TOTAL`). The agent group (All, Local, Outstation) limits the agents (`&seg=local` or `&seg=out`).

The report uses all bills of the agent's parties in the Data tab. The filters of the page (for example Overdue only) do not change it. Phone numbers that the sheet shows with thousand separators ("9,810,006,997") are read as plain numbers.

### Saving as files in a folder

In Chrome or Edge on a computer, both buttons ask you to choose a folder, and then the PDF files are saved there (in a new sub-folder), as normal files, with no ZIP. The browser may refuse system folders such as Downloads. Choose another folder, for example a new folder on the Desktop. Phones, Firefox and Safari cannot save into a folder from a web page, so there the same buttons make one ZIP file.
