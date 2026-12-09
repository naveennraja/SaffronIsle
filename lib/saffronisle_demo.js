// @ts-check
/**
 * Local demo mode for /admin/saffronisle_review: sample drafts held in memory,
 * so the review page can be seen and clicked through without a GitHub token
 * and without creating real branches or pull requests.
 *
 * Switched on by SAFFRONISLE_REVIEW_DEMO=1 when running `next dev`. It can
 * never be on in production: isDemoMode() also requires NODE_ENV to be
 * something other than "production", which `next build` and Vercel always set.
 *
 * Approving, asking for changes and rejecting all work, against the in-memory
 * copy. Restarting the dev server resets it.
 */

const fs = require('fs')
const path = require('path')
const { createMemoryGitHub } = require('./saffronisle_memory_github.js')
const { saveDraft, reviseDraft, requestChanges } = require('./saffronisle_drafts.js')

function isDemoMode() {
  return process.env.SAFFRONISLE_REVIEW_DEMO === '1' && process.env.NODE_ENV !== 'production'
}

const IMAGES = path.join(process.cwd(), 'public/images/articles')
const image = (/** @type {string} */ name) => fs.readFileSync(path.join(IMAGES, name)).toString('base64')

const STAMP_1G = `---
title: "Renewing your Stamp 1G: what to do before it runs out"
description: "A step-by-step guide for Indian graduates in Ireland on renewing Stamp 1G permission, and what to prepare before your appointment."
date: "2026-12-08"
category: "visa"
author: "Nethra Bhaskar"
coverImage: "/images/articles/stamp-1g-renewal.jpg"
coverAlt: "Documents and a passport laid out on a desk"
lastVerified: "2026-12-08"
---

You finished your degree, you got your Stamp 1G, and now the end date on your IRP card is getting closer. Here is what to do, in order.

## Check whether you can renew

Stamp 1G under the Third Level Graduate Programme has a maximum total length. Before you book anything, check how much of it you have used on the [Irish Immigration graduate programme page](https://www.irishimmigration.ie/my-situation-has-changed-since-i-arrived-in-ireland/third-level-graduate-programme/).

<Callout type="tip">
Book your renewal appointment as soon as the booking window opens. Slots go quickly in September and January.
</Callout>

## What to bring

<ChecklistItem id="s1g-1">Passport and current IRP card</ChecklistItem>
<ChecklistItem id="s1g-2">Proof of address</ChecklistItem>
<ChecklistItem id="s1g-3">Private medical insurance</ChecklistItem>
<ChecklistItem id="s1g-4">Card for the registration fee</ChecklistItem>

## After your appointment

Your new IRP card arrives by post. Keep the payment receipt until it does.

This article is general information, not legal advice. Always check the official pages before you apply.
`

const BANKING = (/** @type {string} */ extra) => `---
title: "Opening your first bank account in Ireland"
description: "Which banks Indian students and workers use in Ireland, what documents they ask for, and how long it takes."
date: "2026-12-08"
category: "finances"
author: "Nethra Bhaskar"
coverImage: "/images/articles/quick-guide-irp-pps-and-others.jpg"
coverAlt: "A bank card on a café table"
---

A bank account is one of the first things you will need, for your salary, your rent and your PPS number.

## Which bank?

Most people choose between a traditional bank with branches and an app-only bank. App-only accounts open in minutes; traditional banks can take a week or two.

## What you will need

- Passport
- Proof of address in Ireland
- Your PPS number, if you have one already (see [gov.ie](https://www.gov.ie/en/service/12e6c0-get-a-personal-public-service-pps-number/))
${extra}
`

/** @typedef {import('./saffronisle_drafts.js').GitHub} GitHub */

/**
 * The demo's in-memory GitHub, with sample drafts, made once per server process.
 * @returns {Promise<GitHub>}
 */
function demoGitHub() {
  // Kept on globalThis so that hot reloads in `next dev` do not reset the demo
  // between one click and the next.
  const g = /** @type {any} */ (globalThis)
  if (!g.__saffronisleDemo) g.__saffronisleDemo = seed()
  return g.__saffronisleDemo
}

/** @returns {Promise<GitHub>} */
async function seed() {
  // The in-memory client implements the same calls as the real one.
  /** @type {GitHub} */
  const gh = /** @type {any} */ (createMemoryGitHub({
    'drafts/publish-log.md': '# Publish Log\n\n| Date | Title | Category | Slug |\n|---|---|---|---|\n',
    'public/images/articles/quick-guide-irp-pps-and-others.jpg': { text: '', base64: '' },
    'content/articles/student-life/quick-guide-irp-pps-and-others.mdx': '(existing article)',
    // Live articles, copied from this checkout, for the update samples.
    'content/articles/visa/pps-number-guide.mdx': liveFile('visa/pps-number-guide.mdx'),
    'public/images/articles/pps-number-guide.jpg': { text: '', base64: '' },
    'content/articles/visa/irp-appointment-dublin.mdx': liveFile('visa/irp-appointment-dublin.mdx'),
    'public/images/articles/irp-appointment-dublin.jpg': { text: '', base64: '' },
    // A scheduled article: on the site's branch, but its date has not come yet.
    'content/articles/explore-ireland/christmas-markets-ireland.mdx': CHRISTMAS('2027-01-15', ''),
  }))

  // 1. A new visa article, waiting for Nethra.
  await saveDraft(gh, {
    slug: 'stamp-1g-renewal',
    mdx: STAMP_1G,
    note:
      'SAMPLE DRAFT for the local demo.\n\nNew article on renewing Stamp 1G. All immigration facts are from irishimmigration.ie. ' +
      'I did not have a personal tip from you yet. Could you add one about your own renewal?',
    sources: [
      {
        url: 'https://www.irishimmigration.ie/my-situation-has-changed-since-i-arrived-in-ireland/third-level-graduate-programme/',
        title: 'Third Level Graduate Programme',
        fetchedOn: '2026-12-08',
      },
      { url: 'https://www.reddit.com/r/ireland/', title: 'r/ireland thread on renewal wait times', fetchedOn: '2026-12-07' },
    ],
    images: [
      {
        path: '/images/articles/stamp-1g-renewal.jpg',
        base64: image('immigration-guide.jpg'),
        credit: 'Sample photographer on Unsplash',
        creditUrl: 'https://unsplash.com/',
        licence: 'Unsplash Licence',
      },
    ],
  })

  // 2. A finances article Nethra sent back once, now revised and waiting again.
  const { number } = await saveDraft(gh, {
    slug: 'first-bank-account-ireland',
    mdx: BANKING(''),
    note: 'SAMPLE DRAFT for the local demo.\n\nFills the empty Finances category.',
    sources: [{ url: 'https://www.gov.ie/en/service/12e6c0-get-a-personal-public-service-pps-number/', title: 'Get a PPS number', fetchedOn: '2026-12-08' }],
  })
  const headSha = await gh.branchSha('saffronisle_draft/first-bank-account-ireland')
  await requestChanges(gh, {
    number,
    expectedSha: /** @type {string} */ (headSha),
    note: 'Please add a section on sending money home to India, and mention that some banks ask for a letter from your college.',
  })
  await reviseDraft(gh, {
    slug: 'first-bank-account-ireland',
    mdx: BANKING(
      '- A letter from your college or employer, which some banks ask for\n\n## Sending money home\n\nCompare the exchange rate and the fee together: a "free" transfer can cost more if the rate is poor.\n'
    ),
    note: 'Added a section on sending money home, and the college letter to the documents list.',
  })

  // 3. One Nethra has asked to change, waiting for Claude.
  const third = await saveDraft(gh, {
    slug: 'weekend-trips-from-dublin',
    mdx: `---
title: "Five easy weekend trips from Dublin by bus or train"
description: "Day trips and weekends away from Dublin that need no car, with rough costs for students."
date: "2026-12-08"
category: "explore-ireland"
author: "Nethra Bhaskar"
coverImage: "/images/articles/stamp-1g-renewal.jpg"
coverAlt: "Green hills under a cloudy sky"
---

You do not need a car to see Ireland. These five trips all start from Dublin.

## 1. Howth

A short train ride for cliff walks and fish and chips by the harbour.
`,
    note: 'SAMPLE DRAFT for the local demo.',
    images: [{ path: '/images/articles/stamp-1g-renewal.jpg', base64: image('immigration-guide.jpg') }],
  })
  const thirdSha = await gh.branchSha('saffronisle_draft/weekend-trips-from-dublin')
  await requestChanges(gh, {
    number: third.number,
    expectedSha: /** @type {string} */ (thirdSha),
    note: 'Only one trip so far. Please add the other four, and use a different cover photo from the Stamp 1G article.',
  })

  // 4. An update to a live article (the PPS guide, first published 2025-06-01).
  //    Claude put today's date in the draft; approval must keep 2025-06-01.
  await saveDraft(gh, {
    slug: 'pps-number-guide',
    mdx: withToday(withGovLink(liveFile('visa/pps-number-guide.mdx'), 'https://www.gov.ie/en/service/12e6c0-get-a-personal-public-service-pps-number/', 'gov.ie')),
    note:
      'SAMPLE UPDATE for the local demo.\n\nAdds the official gov.ie link and a not-legal-advice line. ' +
      'Test: after Approve, date should stay 2025-06-01, lastUpdated should be today, and no publish-log row.',
    sources: [{ url: 'https://www.gov.ie/en/service/12e6c0-get-a-personal-public-service-pps-number/', title: 'Get a PPS number', fetchedOn: '2026-12-09' }],
  })

  // 5. An update whose live article is then changed by hand (as if Nethra
  //    fixed it with the Publish form while the draft was open).
  await saveDraft(gh, {
    slug: 'irp-appointment-dublin',
    mdx: withGovLink(liveFile('visa/irp-appointment-dublin.mdx'), 'https://www.irishimmigration.ie/registering-your-immigration-permission/', 'Irish Immigration'),
    note:
      'SAMPLE UPDATE for the local demo.\n\nTest: the live article was edited after this draft began, so the page should warn you, ' +
      'and Approve should ask you to confirm replacing the newer version.',
    sources: [{ url: 'https://www.irishimmigration.ie/registering-your-immigration-permission/', title: 'Registering', fetchedOn: '2026-12-09' }],
  })
  const irp = 'content/articles/visa/irp-appointment-dublin.mdx'
  await gh.commitFiles({
    branch: 'main',
    files: [{ path: irp, text: liveFile('visa/irp-appointment-dublin.mdx') + '\nNethra fixed a typo here with the Publish form.\n' }],
    message: 'Hand edit',
  })

  // 6. An update to a scheduled article (date 2027-01-15, not live yet).
  //    Known issue: the page says "goes live straight away" and approval sets
  //    lastUpdated to today, before the publish date. See the plan file.
  await saveDraft(gh, {
    slug: 'christmas-markets-ireland',
    mdx: CHRISTMAS('2027-01-15', '\n## Galway\n\nEyre Square hosts the biggest market in the west.\n'),
    note:
      'SAMPLE UPDATE for the local demo, of an article scheduled for 15 January 2027.\n\n' +
      'Known issue: this is treated as a live update. Expect "goes live straight away" and lastUpdated = today after Approve.',
  })

  return gh
}

/** @param {string} rel path under content/articles/ */
function liveFile(rel) {
  return fs.readFileSync(path.join(process.cwd(), 'content/articles', rel), 'utf-8')
}

/** Adds a government link and the disclaimer, so an old article passes the rules. */
function withGovLink(/** @type {string} */ mdx, /** @type {string} */ url, /** @type {string} */ label) {
  return `${mdx.trimEnd()}\n\nThe official details are on [${label}](${url}).\n\nThis article is general information, not legal advice.\n`
}

/** Sets date to today, as a careless draft might. */
function withToday(/** @type {string} */ mdx) {
  return mdx.replace(/^date:.*$/m, `date: "${new Date().toISOString().slice(0, 10)}"`)
}

function CHRISTMAS(/** @type {string} */ date, /** @type {string} */ extra) {
  return `---
title: "Christmas markets in Ireland worth the trip"
description: "Where to find Ireland's best Christmas markets, and how to get there without a car."
date: "${date}"
category: "explore-ireland"
author: "Nethra Bhaskar"
coverImage: "/images/articles/irp-appointment-dublin.jpg"
coverAlt: "Lights over a market square"
---

Every December, towns across Ireland light up with markets.

## Dublin

Small markets pop up around the city centre through December.
${extra}`
}

module.exports = { isDemoMode, demoGitHub }
