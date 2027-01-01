# School version of the grade manager

This folder contains a school-wide version of the grade manager and a separate global school-management page.

## Files to host together

- `index.html` — principal and teacher sign-in, school creation/joining, gradebook, teacher approvals and group assignments. It is the default page for static hosting.
- `school-app.html` — same school app with an explicit filename.
- `school-client.js` — Firebase sign-in, one-time code redemption, school selection and the school access panel.
- `firebase-config.js` — Firebase web configuration for project `grade-manager-9ce66`.
- `school-admin.html` — global page for issuing one-use organization numbers and pausing/reactivating schools.
- `firestore.rules` — server-enforced role and group access.
- `firebase.json` — points Firebase CLI to these rules.

Upload the files together to the same static hosting folder. The HTML page imports the JavaScript files by relative path.

## One-time Firebase setup

1. In Firebase Authentication, enable **Google** sign-in.
2. In **Authentication → Settings → Authorized domains**, add the domain serving the pages. For the current Render site, add `libraryzone.onrender.com`; if you also publish on GitHub Pages, add its hostname too. Enter hostnames without `https://` or a page path.
3. Create the Cloud Firestore database.
4. Replace the existing Firestore Rules with the contents of `firestore.rules`. The old rule only supports the previous personal data path; this file adds school, membership and group rules while retaining owner-only read access for migration. Publishing rules does not delete the old documents. If you use Firebase CLI from this folder, `firebase.json` is already configured for these rules.
5. Sign in to `school-admin.html` with the Google account that should manage all schools. The page will show that account's Firebase UID. In Firestore, create `platformAdmins/{UID}` with `{ "active": true }`. This one-time console step makes that account the global administrator; there is no email address hardcoded in the files. The app does not let users grant themselves this role.
6. Reload the management page. Generate an organization number and give it to the principal.

## School workflow

1. The principal opens `school-app.html`, signs in, selects **Crear organización**, enters the school name and the one-use number, then creates the school. The number is consumed as part of the same atomic Firestore batch, so it cannot register a second school.
2. Teachers sign in, select **Unirme a una escuela**, and send an access request.
3. The principal opens **Administrar accesos**, approves each request, and selects the groups that teacher may use. The principal can later change those groups or remove the teacher.
4. Teachers see only assigned groups. The gradebook stores each term/group separately, and Firestore rules check the teacher's assignment for every read and write. The global school-management page does not have permission to read student gradebook documents.

When creating a school, the principal can optionally import the records already saved in that browser or the previous app's Firebase document at `users/{principalUid}/appData/main`. The new rules preserve read-only access to that document for its owner; they do not delete it. After the import, the old single-user app can no longer write to that legacy document. If the school has already been created, export a JSON backup from the old app and import it while signed in as the principal.

## Global school management

The global page lists schools, their status and principal UID, and one-use numbers with their redemption status. The global administrator can pause or reactivate a school. Pausing a school blocks member access while retaining its records. Permanent school deletion is intentionally not exposed in the page.

The principal and teachers use their own Google accounts. Student data stays in Firestore paths under each school, with the rules granting principals full school access and teachers access only to assigned group documents.
