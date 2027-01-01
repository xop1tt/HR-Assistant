import type { Answer, AnswerId } from './helpdesk'

// Ответы раздела «Помощь» на английском. Разметка и правила — в helpdesk.ts; ссылки в ответе те же, что в русском.
export const EN: Record<AnswerId, Answer> = {
  // ---------- Getting started ----------
  start: {
    q: 'Where to start',
    k: 'first steps begin guide tutorial how to use quick start new user',
    a: `Getting from a job to a decision about a candidate takes five steps.
1. Connect AI: [[providers|AI providers]] → “Add provider”. Without it resumes upload but are not scored. You do this once.
2. Create a job: open [[page:vacancies|Jobs]], click “New job” and paste its text. AI picks out the requirements, and you check them.
3. Upload resumes: as files, as a ZIP archive, or from hh.ru and SuperJob.
4. Wait for the scores. They are made in the background, so you don’t have to watch the app.
5. Read the reports and decide: “Invite”, “On hold” or “Reject”.
The decision is always yours. The app never sends anything to candidates by itself.`,
  },
  today: {
    q: 'What the “Today” page shows',
    k: 'home main start page daily summary attention bell notifications',
    a: `[[page:today|Today]] is a to-do list across all jobs: how many candidates are waiting for a decision, how many resumes arrived in 24 hours, and what is still being processed.
@attention
The bell in the title bar, at the top right, collects the same things as notifications. A dot on it means there is something new; it disappears when you open the list.`,
  },
  find: {
    q: 'How to find a job or a candidate quickly',
    k: 'search ctrl k shortcut command palette lookup',
    a: `Press **Ctrl+K** or click the search bar at the top of the window and start typing a candidate’s name or a job title. Choose a line with the arrows and press Enter to open it. The keyboard layout does not matter.
Actions are there too: create a job, open reports or settings.
To look through everyone at once, open [[page:candidates|Candidates]]: it lists people from all jobs, with filters by score, decision and job.`,
  },
  keys: {
    q: 'Keyboard shortcuts',
    k: 'hotkeys keys keyboard fast',
    a: `- **Ctrl+K**: search and commands from any page.
- **Ctrl+,** (comma): settings, in the Windows app.
- **Esc**: close a window, a hint or a menu.
In one-by-one review:
- **1** to invite, **2** for on hold, **3** to reject with a reason.
- **J** or **→** for the next candidate, **K** or **←** for the previous one.
- **E** to show or hide the resume panel, **I** for interview questions, **Esc** to leave the review.
The keys work in any keyboard layout.`,
  },
  // ---------- Jobs ----------
  'vac-new': {
    q: 'How to create a job',
    k: 'new vacancy add wizard text description position',
    a: `1. Open [[page:vacancies|Jobs]] and click “New job”.
2. Enter a title and paste the whole job text, as it appears on the website. If you have no text, leave the field empty and add requirements by hand.
3. Check the requirements AI picked out: delete what is not needed and add what is missing. Every resume will be scored against them.
4. Add resume files or skip this step.
5. Click “Create job” or “Create and start analysis”.
You can create a job without requirements, but you will not be able to upload resumes to it: there is nothing to compare them with.`,
  },
  'vac-reqs': {
    q: 'How required and preferred items differ',
    k: 'importance weight key important must nice criteria requirements',
    a: `@kinds
You choose the importance in the “Edit requirements” window: open the job and click “…” at the top right.
Write requirements short and one at a time: “SQL”, “2+ years in retail”. AI handles five short requirements better than one long requirement with five parts.`,
  },
  'vac-edit': {
    q: 'How to change requirements and what happens to the scores',
    k: 'edit outdated recalculate rescore update job title rename',
    a: `Open the job, click “…” at the top right and choose “Edit requirements”. You can change the title there too.
@reqEdit
You can recalculate everyone at once: the “Recalculate” button appears above the list of candidates.`,
  },
  'vac-copy': {
    q: 'How to copy or delete a job',
    k: 'duplicate similar remove close archive vacancy',
    a: `In the [[page:vacancies|Jobs]] list click “…” at the end of the row.
- “Duplicate” makes a new job with the same requirements and no candidates. Handy when you are looking for a similar person.
- “Delete…” removes the job with all its resumes and reports. They cannot be brought back. Only the owner can delete jobs.
There is no separate archive. If a job is closed but you still need the data, just leave it in the list.`,
  },
  'vac-overview': {
    q: 'What is on the “Overview and requirements” tab',
    k: 'job summary coverage pool leaders queue processing',
    a: `This is the whole picture of the job: how many candidates are recommended, how many are waiting for a decision, and which resumes are still being processed.
**AI summary of candidates.** Click “Write a summary” once at least two scores are ready.
@pool
**Requirement coverage.**
@coverageAll`,
  },
  // ---------- Resumes ----------
  upload: {
    q: 'How to upload resumes and which files work',
    k: 'upload load add file cv pdf docx doc rtf odt txt zip archive format size megabytes how many',
    a: `Open the job and click “Upload resumes”. You can choose many files at once.
- Formats: PDF, DOCX, DOC, RTF, ODT, TXT.
- One file: up to 10 MB.
- A ZIP archive: up to 100 MB. The app takes the resumes out of it by itself.
- Up to 100 resumes at a time. If you have more, upload them in several goes.
Scoring starts by itself. While it runs, you can work with other candidates or leave the job page.`,
  },
  'upload-fail': {
    q: 'Why a resume did not upload',
    k: 'upload error no text found scan photo duplicate already uploaded broken password ocr recognition',
    a: `The app shows the reason next to the file name. Usually it is one of these:
- **The resume is already uploaded**: this job has a candidate with the same text. You don’t need it twice.
- **No text was found in the file**: it is a scan or a photo. On a company server scans are usually recognized automatically. A single computer may have no recognition: ask the candidate for a file with normal text, or save the resume from the website again.
- **The file could not be read**: it is damaged or protected with a password. Open it and save it as a new PDF.
- **An old DOC does not open**: save it in Word as DOCX or PDF.
- **The file is larger than 10 MB**: large pictures inside are usually to blame. Save it as a smaller PDF.
The other files from the same batch upload as usual.`,
  },
  'boards-search': {
    q: 'How to search for candidates on hh.ru and SuperJob',
    k: 'job boards headhunter import find resumes website sourcing',
    a: `First the job board has to be connected: [[sources|Employer accounts]].
1. Open the job, click “…” at the top right and choose “Search job boards”.
2. Check the search words, region, experience and salary, then click “Search”.
3. Tick the resumes that fit, up to 20 at a time.
4. Click “Add to the job”. After that they are scored just like uploaded files.
Only the resumes you add get into the app, without the name, age, gender and photo. The rest of what was found is not saved.`,
  },
  contacts: {
    q: 'How to see the contacts of a candidate from a job board',
    k: 'phone email call reach open contacts paid',
    a: `Open the candidate and click “Show contacts” under their name. The app will ask the job board for them.
The website may count this as a paid view for your company, so the app asks you first. Contacts are shown on the screen and are not saved, and the fact that you opened them goes to the activity log.
The owner decides for each job board who can open contacts: [[sources|Employer accounts]] → “Edit”.
If the resume was uploaded as a file, there is no such button: the contacts are in the file itself, see the “Resume file” link above the name.`,
  },
  // ---------- AI scoring ----------
  score: {
    q: 'What a candidate’s score means',
    k: 'rating percent match 100 why low score points',
    a: `@score
How each requirement counts: confirmed gives the full weight, stated without examples gives three quarters, not in the resume gives half, and does not match gives zero.
The app itself calculates the score from these marks, not the AI “by eye”, so the rules are the same for everyone.`,
  },
  verdict: {
    q: 'When a candidate is “Recommended”, “Uncertain” or “Not recommended”',
    k: 'recommendation ai conclusion threshold 75 50 advice',
    a: `@recommendation
This is why a candidate with a score of 80 may be not recommended: one required item is clearly not met. If that requirement is not really so strict, [[?vac-reqs|make it preferred]].`,
  },
  statuses: {
    q: 'What “Confirmed”, “Stated” and “Not in the resume” mean',
    k: 'requirement status color square quote footnote number green blue gray red coverage',
    a: `@statuses
**Colors in the list of candidates**
@coverage`,
  },
  wrong: {
    q: 'AI got a score wrong. What to do',
    k: 'incorrect mistake disagree hallucination check again second opinion rerun',
    a: `It happens: AI may misunderstand the wording or miss a line.
1. Click the number next to a requirement: the app will show the place in the resume that AI relied on.
2. If you have doubts, click “Second opinion” in the report.
3. If AI misunderstood the requirement, [[?vac-edit|word it more precisely]] and recalculate the scores.
4. “Run the analysis again” at the bottom of the report scores the resume from scratch. The previous version stays on the “History” tab.
@second
The decision is still yours: it does not have to match the AI’s advice.`,
  },
  'no-analysis': {
    q: 'Why there is no score or it says “Analysis error”',
    k: 'no analysis not scored stuck slow analyzing empty provider does not respond',
    a: `The reason is written on the candidate’s page. Usually it is one of these:
- **AI is not connected**: the list says “No analysis”. Connect AI: [[providers|AI providers]].
- **The monthly budget has run out**: increase it or wait for the next month: [[budget|Monthly budget, ₽]].
- **The daily limit has run out**: new scores will become available within 24 hours: [[daily-limit|Resumes per person per day]].
- **The provider did not respond**: the problem is on its side, in the internet connection or in the balance of your account there. The app will try a couple more times by itself.
Once the cause is fixed, open the candidate and click “Run the analysis again”.
If scoring is just taking long, look at the queue on the “Overview and requirements” tab of the job.`,
  },
  chat: {
    q: 'How to ask AI about a candidate',
    k: 'chat question conversation talk',
    a: `Open the candidate. On the right there is an “AI chat” tab: type a question and press Enter. If there is no panel on the right, click “Show resume” at the top.
@chat
Everyone who can see this candidate can see the chat. You can delete it with the trash icon under the question field.`,
  },
  report: {
    q: 'How to read a candidate’s report and print it',
    k: 'dossier card interview questions contradictions pdf print history versions save report',
    a: `At the top are the score, the AI’s advice and a short conclusion. Below are three tabs.
- **Basis**: each requirement with a quote from the resume, contradictions, strengths and what to check.
- **Interview questions**: what to ask, why, and what a good answer sounds like. One button copies them all.
- **History**: earlier scores and everything done with the candidate.
To save the report, click “Print or PDF” at the bottom and choose “Save as PDF” in the print window. The questions are included.
If it says that this is a preliminary score by the fast model, a detailed report was not made to save money. The “Full report” button makes it for this person.`,
  },
  // ---------- Decisions ----------
  decide: {
    q: 'How to invite a candidate, put them on hold or reject',
    k: 'decision invitation interview reserve refusal reason undo cancel change letter',
    a: `There are three equal ways.
- **From the list:** “…” at the end of the candidate’s row. “Remove decision” is there too, if you change your mind.
- **For several people at once:** tick them, and a bar with buttons appears at the bottom.
- **One by one:** the “One by one” button on the job page.
When you reject someone, the app asks for a reason. It is used in the activity log and in [[page:reports|reports]].
@decision`,
  },
  triage: {
    q: 'How to review candidates one by one',
    k: 'triage queue in a row fast review keys',
    a: `Open the job and click “One by one”. The app shows everyone who has a score but no decision, one after another. After a decision the next candidate opens right away.
If a filter is on in the list, only the people who match it get into the queue.
The keyboard is the fastest way: **1** to invite, **2** for on hold, **3** to reject, arrows to move back and forth. The keyboard icon at the top right shows all the keys.
You can leave at any time: the decisions you made are already saved.`,
  },
  matrix: {
    q: 'How to compare candidates',
    k: 'matrix comparison table side by side differences',
    a: `Open the job and click “Matrix”.
@matrix
**Side-by-side comparison**
@compare
Both tables can be printed or saved as PDF, and the matrix can also be downloaded as Excel.`,
  },
  list: {
    q: 'How to set up the list of candidates',
    k: 'columns filter sort order strong find name table',
    a: `Above the list in a job:
- the “Strong”, “Uncertain” and “Not passing” buttons show the group you need;
- the “Candidate name” field searches by name and file name;
- next are the filter by decision and the order: by score, by date or by name;
- “Columns” sets which columns to show. For example, you can add “Consent to processing”.
Your choice of columns is remembered in your account.`,
  },
  excel: {
    q: 'How to export candidates to Excel',
    k: 'export download spreadsheet xlsx report manager client',
    a: `Open the job, click “…” at the top right and choose “Download as Excel”. The file has the candidates, their scores and the marks for each requirement.
To export only a few people, open “Matrix”, tick 2 to 5 of them, click “Compare selected” and download the table from there.
The file contains people’s data, so store it carefully. The export is recorded in the activity log.`,
  },
  reports: {
    q: 'What reports show',
    k: 'analytics statistics funnel spending recruiters performance time rejection reasons',
    a: `In [[page:reports|Reports]] choose a period and a job. You will see:
- how many resumes got to a score, a decision and an interview;
- how often decisions matched the AI’s advice;
- how much time passes before a decision;
- why people were rejected.
A recruiter sees only their own decisions in the staff table. Only the owner sees spending on AI.
**The AI’s advice and your decision**
@agreement`,
  },
  // ---------- AI ----------
  'ai-connect': {
    q: 'How to connect AI',
    k: 'key api gigachat yandexgpt provider add token openai set up neural network',
    a: `1. Open [[providers|AI providers]] and click “Add provider”.
2. Choose a service. If you don’t know which, take GigaChat or YandexGPT: both work in Russia.
3. Click “Open the key page” and get a key by following the steps on the screen. In the Windows app the copied key is filled in by itself.
4. Click “Connect”. The app checks the key and chooses the models by itself.
@provider`,
  },
  'ai-models': {
    q: 'Which models to choose and how to pay less',
    k: 'fast smart fallback cheaper accurate screening savings cost expensive mode',
    a: `You set this here: [[models|Which model does what]].
@models
If the bill seems high, start with the “Screen first” or “Cheaper” option and set a [[budget|Monthly budget, ₽]].`,
  },
  'ai-down': {
    q: 'The provider is not responding or the key does not work',
    k: 'connection error wrong key 401 check unavailable timeout',
    a: `Open [[providers|AI providers]]: the reason is written under the “not responding” label.
- **The key does not work**: get a new one on the provider’s website, click “Edit” and paste it.
- **The money or the package has run out**: top up your account on the provider’s website.
- **No connection**: check the internet. In an office the network administrator may be blocking the provider’s website.
To test it, click “Check” in the model’s row: [[models|Which model does what]].
To keep working when this happens, connect a second provider and make its model the fallback: it takes over if the main one does not answer.`,
  },
  'ai-budget': {
    q: 'How to limit spending on AI',
    k: 'budget limit money rubles spend bill warning exhausted price',
    a: `First enter the [[prices|Model prices]] from the provider’s website, otherwise the app cannot count rubles.
Then set the [[budget|Monthly budget, ₽]].
@budget
[[budget-warn|Warn when spending reaches, %]] lets you know in advance. [[daily-limit|Resumes per person per day]] keeps anyone from uploading a huge archive by accident.
You pay the provider directly. The app only counts and stops the analysis; it does not top up your account.`,
  },
  'ai-tokens': {
    q: 'What tokens are and where the price comes from',
    k: 'tariff million tokens cost of one resume pricing how much cost paid',
    a: `@tokens
@prices
The table is here: [[prices|Model prices]].`,
  },
  // ---------- Job boards ----------
  'boards-connect': {
    q: 'How to connect hh.ru or SuperJob',
    k: 'job board application client id secret redirect uri registration headhunter',
    a: `You need your company’s paid access to the resume database and an “application”, which is a permission issued by the website itself.
1. Open [[source-apps|Which job boards can be connected]] and click “Application registration” next to the website you need.
2. Fill in the form. Copy the return address from the settings page.
3. When the website approves the request, it gives you a Client ID and a key.
4. In the [[sources|Employer accounts]] block click “Add job board” and paste them.
5. Click “Sign in to the job board” and sign in with the employer account.
The website may take several days to check the form, and the app cannot speed that up.
If a blank page opens after you sign in, copy its whole address and click “Finish sign-in manually”.`,
  },
  // ---------- Account ----------
  'password-change': {
    q: 'How to change the password, name or photo',
    k: 'login email avatar profile edit',
    a: `All of this is in the “Account” section:
- [[password|Password]]: you need the current password and a new one of at least 10 characters.
- [[name|Name]]: it is shown in the menu on the left and in the activity log.
- [[photo|Photo]]: JPG, PNG or WebP.
- [[login|Login]]: you can change it if you work on a single computer.
On a company server you sign in with your work email. It cannot be changed in the app: if your email has changed, ask the owner to add you with the new one.`,
  },
  'password-lost': {
    q: 'I forgot my password. How do I sign in',
    k: 'restore access cannot sign in reset recovery code lost login windows hello pin fingerprint',
    a: `**If you work on a single computer.** On the sign-in screen click “Forgot password?”, enter your login, the recovery code and a new password. The app gives you a new code right away: save it, the old one will not work again. If two-factor sign-in is on, you will also need a code from your authenticator app.
**Forgot your login or lost the code.** On the same screen click “Confirm with Windows Hello” and enter your Windows PIN, use your fingerprint or look at the camera. The app shows your login and lets you set a new password. If Windows Hello is not set up, set a PIN first: Windows Settings → Accounts → Sign-in options.
**If you work with a company server.** Your login is your work email. On the sign-in screen click “I can’t sign in”:
- “Link by email”: you get a letter with a link to set a new password. The link is valid for 30 minutes. This option is there if email is set up on the server.
- “Request to the owner”: they make sure it is you and give you a one-time link.
**If you are the owner.** Requests are shown in the [[members|Users]] section, and you can issue a link without a request too: “Forgot password” in the employee’s row. If you are the only owner and can’t sign in yourself, whoever maintains the server can create a link.
Also check the keyboard layout and Caps Lock. After five wrong attempts, sign-in is closed for 15 minutes.`,
  },
  'two-factor': {
    q: 'How to turn on sign-in with a code from your phone',
    k: 'two-factor authentication 2fa authenticator apple passwords 1password qr lost phone backup code',
    a: `@twoFactor
1. Open [[two-factor|Two-factor sign-in]], click “Turn on” and enter your password.
2. Point the camera of your authenticator app at the QR code and type the 6 digits it shows.
3. Save the backup codes and tick that you have done it.
**New phone.** While you still have the old one, click “Change phone” in the same row and scan with the new one.
**Lost phone.** At the second sign-in step click “No phone? Use a backup code” and enter one of the codes you saved. Then link a new phone.
**No phone and no codes.** On a company server, ask the owner: in the [[members|Users]] list they can remove the protection with “Reset” or together with a new password. On your own computer, click “Forgot password?” → “Confirm with Windows Hello” and tick that the phone and the codes are lost.
The code doesn’t work? Check that your phone sets the time automatically. After five wrong codes, sign-in is closed for 15 minutes.`,
  },
  recovery: {
    q: 'What the recovery code is for',
    k: 'spare key new code lost issue',
    a: `@recovery
If you lost the code but remember the password, get a new one: [[recovery|Recovery code]] → enter your password → “Get a new code”.
If you lost both the code and the password, Windows Hello gives you access back: [[?password-lost|what to do]].
The recovery code only replaces the password. To sign in without your phone you need backup codes: [[?two-factor|how they work]].`,
  },
  'sign-out': {
    q: 'Why the app asks me to sign in again and how to sign out everywhere',
    k: 'signed out session remember all devices lost laptop logout',
    a: `**On a single computer.** Tick “Remember me on this computer” on the sign-in screen: the password will not be asked for 30 days.
**On a company server.** A sign-in lasts for a limited time, and the app also signs you out when you are inactive if the owner has set it so: [[idle|Sign out when inactive]].
**Sign out everywhere.** Click “Sign out everywhere” in the [[logout-all|Sign out on all devices]] row.
@logoutAll`,
  },
  // ---------- Team ----------
  invite: {
    q: 'How to add an employee',
    k: 'invite user recruiter colleague link temporary password team',
    a: `You can work together when the app is connected to a company server.
**With a link:** [[invite|Invite with a link]] → choose a role → “Create link” → send it to the employee. The link is shown once, so copy it right away.
**With a temporary password:** [[add-user|Add with a temporary password]]. Give the password in person; at the first sign-in the app asks the employee to choose their own.
@invite
Employees can also register themselves if you allow it: [[signup|Who can create an account]].`,
  },
  roles: {
    q: 'What the owner can do and what a recruiter can do',
    k: 'rights access role administrator permissions why can’t I see a setting',
    a: `**A recruiter** creates jobs, uploads resumes, reads AI reports and makes decisions.
**The owner** can do all of that and also:
- delete jobs and export all of a candidate’s data;
- connect AI and job boards and set the budget;
- add and disable employees;
- set how long resumes are kept and view the activity log.
That is why only the owner sees some of the settings. A role is changed in the list: [[members|Users]]. You cannot change your own role; another owner has to do it.
When you work on a single computer, you are the owner.`,
  },
  'user-off': {
    q: 'An employee has left. How to close their access',
    k: 'disable delete remove user block session fired',
    a: `Open [[members|Users]] and click “Disconnect” in their row. They will no longer be able to sign in.
Their jobs and decisions stay, and the others can see them. You can bring the access back later in the same place.
“End” next to the number of sessions is different: the employee is signed out on all devices but can sign in again.`,
  },
  'team-security': {
    q: 'Which sign-in rules can be set for employees',
    k: 'security policy password length expiry domain registration inactivity',
    a: `Everything is in the “Security” section:
- [[idle|Sign out when inactive]]: after how many minutes without activity the password is needed.
- [[pw-length|Minimum length]] and [[pw-classes|Password composition]]: how complex it has to be.
- [[pw-age|Password expiry]]: how often to change it.
- [[signup|Who can create an account]]: only by invitation, or by themselves.
- [[domains|Work email domains]]: which emails can be used to register.
New password rules apply to new passwords; old ones keep working until they are changed.`,
  },
  // ---------- Data ----------
  privacy: {
    q: 'What AI sees in a resume',
    k: 'personal data 152-fz anonymization confidentiality leak safety abroad gdpr',
    a: `@privacy
You can see exactly what was sent for each candidate: the “Resume text” tab on the right.
The owner decides whether data may be sent abroad: [[policy|Where resumes can be sent]].`,
  },
  storage: {
    q: 'Where resumes are stored and how to make a copy',
    k: 'data computer server backup lose save database',
    a: `It depends on how you work: [[mode|Where data is stored]].
@mode
There is no separate “Make a copy” button in the app. On a single computer you can save what matters like this: [[?excel|a table in Excel]] and [[?report|a report as PDF]]. On a server, copies are made by the person who maintains it.`,
  },
  retention: {
    q: 'When resumes are deleted automatically',
    k: 'retention period automatic deletion days candidates disappeared missing',
    a: `When the period set by the owner ends: [[retention|Resume retention period]].
@retention
If candidates have “disappeared”, check this period and the [[audit|Activity log]]: it shows what was deleted.`,
  },
  consent: {
    q: 'A candidate asks to delete their data',
    k: 'consent withdrawn personal data 152-fz gdpr export right remove candidate',
    a: `1. Open the candidate.
2. At the bottom of the report click “Consent withdrawn: delete data” and confirm. The file, text, score and history are deleted forever; only a note about the deletion stays in the activity log.
If the person first asks to see what you store about them, the owner can click “Export candidate data” in the same place.
**Marking consent**
@consent`,
  },
  audit: {
    q: 'How to find out who did what in the app',
    k: 'log history actions audit who deleted who opened export csv',
    a: `Open the [[audit|Activity log]].
@audit
The history of one candidate is quicker to see in their report, on the “History” tab.`,
  },
  transfer: {
    q: 'How to move from one computer to a company server',
    k: 'migration move data switch server address connect',
    a: `1. Get the server address and the owner account on it from your administrator.
2. Open [[transfer|Move data to a server]], enter the address, email and password, and click “Move”.
3. When the move is finished, switch the app: [[mode|Where data is stored]] → “Company server” → enter the [[server-url|Server address]] → “Save”.
@transfer
How to install the server itself is described [[wiki:Установка-на-сервер|in the administrator’s documentation]] (in Russian).`,
  },
  // ---------- App ----------
  look: {
    q: 'How to change the theme, colors and background',
    k: 'light dark appearance color picture wallpaper accent reset design',
    a: `Start with what changes the most:
- [[theme|Theme]]: light, dark or the same as Windows.
- [[preset|Preset]]: the background, color and contrast with one button.
- [[accent|Accent color]]: the color of buttons and links.
- [[background|Workspace background]]: a picture, a color or a gradient.
You see the changes right away, but they are kept only when you click “Save” at the bottom of the window.
If you get lost, click [[look-reset|Reset appearance]]. Only you see this look; your colleagues have their own.`,
  },
  readable: {
    q: 'The text is hard to read. What to do',
    k: 'small font bigger larger pale contrast eyes vision animation',
    a: `- [[font|Font size]]: increase it to 110 or 120%.
- [[contrast|High contrast]]: gray text and borders become more visible.
- [[theme|Theme]]: the light one is usually easier to read in the daytime and in a bright office.
- [[motion|No animations]]: if movement on the screen tires you.
If the background gets in the way, increase [[opacity|Panel opacity]] or choose “None” in the [[background|Workspace background]] row.`,
  },
  language: {
    q: 'How to switch the language',
    k: 'english russian translation reports in another language',
    a: `Choose it here: [[language|Language]], then click “Save”. You can also change the language on the sign-in screen.
@language`,
  },
  unsaved: {
    q: 'Why settings do not close and the bar at the bottom shakes',
    k: 'unsaved changes save discard window does not close',
    a: `You changed something and have not decided whether to keep it. Click “Save” or “Discard” at the bottom of the window, and the settings will close.
This keeps changes from being lost by accident. Action buttons such as “Check now” or “Create link” work right away and don’t need saving.`,
  },
  updates: {
    q: 'How to update the app',
    k: 'new version beta stable channel download install upgrade',
    a: `Open [[updates|App updates]] and click “Check now”. If there is a new version, buttons to download and install it appear.
Once the new version is downloaded, a blue “Restart to update” button appears at the bottom left, above your account. Click it: the app will close, update and open again.
To avoid doing this by hand, turn on [[auto-download|Check for and download updates automatically]] and [[auto-install|Install updates automatically]].
**Which versions to get: “Stable” or “Beta”**
@channel
If there are no install buttons, the app was installed by your company administrator, who also updates it. In a browser there is nothing to update.`,
  },
  tray: {
    q: 'I closed the window but the app is still running. How to exit completely',
    k: 'tray icon clock cross minimize background exit close quit',
    a: `The cross hides the window to an icon next to the Windows clock. This way resumes keep being scored in the background.
- To open the window again, click the icon.
- To exit completely, right-click the icon → “Exit”. Unfinished scores will continue the next time you start the app.
If you don’t see the icon, click the “Show hidden icons” arrow next to the clock.`,
  },
  crash: {
    q: 'The app broke. How to report an error',
    k: 'crash bug support developer report log github write contact',
    a: `After a crash the app itself offers to send a report. You can turn this on or off here: [[crash|Crash reports]].
@crash
If the window did not appear, write on the [[issues|issues page on GitHub]]: what you did, what you expected and what happened. Don’t attach resumes or keys: everyone can see that page.
The details are in the logs: [[logs|App logs]] → “Log folder”.`,
  },
  'server-fail': {
    q: 'The app does not connect to the server',
    k: 'no connection server address error does not open vpn',
    a: `1. Check whether other websites open and whether your work VPN is on, if you need one.
2. Check the [[server-url|Server address]]: it starts with https:// and has no extra characters.
3. Click “Try again” under the error message.
4. If that did not help, ask your administrator whether the server is working.
If the app cannot open the server when it starts, the start page has “Work on this computer”. The data there is separate and does not mix with the server’s.`,
  },
  more: {
    q: 'Where to read more',
    k: 'documentation manual wiki guide administrator installation license',
    a: `The full documentation is on GitHub. It is in Russian and opens in your browser:
- [[wiki:Возможности|What the app can do]]
- [[wiki:Настольная-программа|The desktop app]]
- [[wiki:Модели-ИИ|AI models]]
- [[wiki:Площадки-с-резюме|Job boards]]
For administrators: [[wiki:Установка-в-компании|installing in a company]] and [[wiki:Установка-на-сервер|installing on a server]].
The [[source|source code and AGPL-3.0 license]] are on GitHub too.
@license`,
  },
}
