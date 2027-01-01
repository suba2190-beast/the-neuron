// Sample starter topics and clearly labelled sample sources.
// Rules: public Australian GP guideline homepages only; never invent page numbers,
// publication dates, citations, or excerpts. Zero patient data.

export function buildStarterTopics(nowIso) {
  return [
    { id: "topic-gp-practice", name: "GP Practice", parentId: null, order: 1, description: "Billing, referrals, consultation skills and general practice systems.", createdAt: nowIso, updatedAt: nowIso },
    { id: "topic-medicare", name: "Medicare & Billing", parentId: "topic-gp-practice", order: 1, description: "MBS item guides and billing references.", createdAt: nowIso, updatedAt: nowIso },
    { id: "topic-referrals", name: "Referrals & Consults", parentId: "topic-gp-practice", order: 2, description: "Referral pathways and consultation structures.", createdAt: nowIso, updatedAt: nowIso },

    { id: "topic-endocrinology", name: "Endocrinology", parentId: null, order: 2, description: "Thyroid, diabetes and endocrine primary care references.", createdAt: nowIso, updatedAt: nowIso },
    { id: "topic-thyroid", name: "Thyroid Disorders", parentId: "topic-endocrinology", order: 1, description: "Hypothyroidism, hyperthyroidism and thyroid investigations.", createdAt: nowIso, updatedAt: nowIso },
    { id: "topic-diabetes", name: "Diabetes", parentId: "topic-endocrinology", order: 2, description: "Type 2 diabetes screening, management and medicines.", createdAt: nowIso, updatedAt: nowIso },

    { id: "topic-paediatrics", name: "Children's Health", parentId: null, order: 3, description: "Paediatric clinical practice guidelines and common presentations.", createdAt: nowIso, updatedAt: nowIso },
    { id: "topic-rashes", name: "Common Rashes", parentId: "topic-paediatrics", order: 1, description: "Childhood viral exanthems and skin presentations.", createdAt: nowIso, updatedAt: nowIso },

    { id: "topic-dermatology", name: "Dermatology", parentId: null, order: 4, description: "Primary care dermatology visual references and guides.", createdAt: nowIso, updatedAt: nowIso }
  ];
}

export function buildSampleDataset() {
  const now = new Date().toISOString();
  const topics = buildStarterTopics(now);

  const sources = [
    {
      id: "sample-src-mbs",
      type: "link",
      title: "[Sample] MBS Online — Medicare Benefits Schedule",
      url: "https://www.mbsonline.gov.au/",
      normalizedUrl: "https://www.mbsonline.gov.au",
      publisher: "Australian Government Dept of Health",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "public",
      topicIds: ["topic-medicare"],
      status: "filed",
      readingState: "reviewed",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-ajgp",
      type: "link",
      title: "[Sample] Australian Journal of General Practice (AJGP)",
      url: "https://www1.racgp.org.au/ajgp/home",
      normalizedUrl: "https://www1.racgp.org.au/ajgp/home",
      publisher: "RACGP",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "public",
      topicIds: ["topic-thyroid", "topic-diabetes"],
      status: "filed",
      readingState: "reviewed",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-racgp-gplearning",
      type: "link",
      title: "[Sample] RACGP gplearning Portal",
      url: "https://www.racgp.org.au/education/professional-development/online-learning/gplearning",
      normalizedUrl: "https://www.racgp.org.au/education/professional-development/online-learning/gplearning",
      publisher: "RACGP",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "login_required",
      topicIds: ["topic-referrals"],
      status: "filed",
      readingState: "unread",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-etg",
      type: "link",
      title: "[Sample] Therapeutic Guidelines (eTG) Homepage",
      url: "https://www.tg.org.au/",
      normalizedUrl: "https://www.tg.org.au",
      publisher: "Therapeutic Guidelines",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "subscription",
      topicIds: ["topic-diabetes"],
      status: "filed",
      readingState: "unread",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-rch",
      type: "link",
      title: "[Sample] RCH Melbourne Clinical Practice Guidelines",
      url: "https://www.rch.org.au/clinicalguide/",
      normalizedUrl: "https://www.rch.org.au/clinicalguide",
      publisher: "Royal Children's Hospital Melbourne",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "public",
      topicIds: ["topic-rashes"],
      status: "filed",
      readingState: "reviewed",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-dermnet",
      type: "link",
      title: "[Sample] DermNet — Dermatology Resource",
      url: "https://dermnetnz.org/",
      normalizedUrl: "https://dermnetnz.org",
      publisher: "DermNet",
      jurisdiction: "International",
      publicationDate: "unknown",
      accessStatus: "public",
      topicIds: ["topic-dermatology", "topic-rashes"],
      status: "filed",
      readingState: "unread",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-amh-inbox",
      type: "link",
      title: "[Sample] Australian Medicines Handbook (AMH) Homepage",
      url: "https://amhonline.amh.net.au/",
      normalizedUrl: "https://amhonline.amh.net.au",
      publisher: "AMH",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "subscription",
      topicIds: [],
      status: "inbox",
      readingState: "unread",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    },
    {
      id: "sample-src-racgp-redbook-inbox",
      type: "link",
      title: "[Sample] RACGP Clinical Guidelines Hub",
      url: "https://www.racgp.org.au/clinical-resources/clinical-guidelines",
      normalizedUrl: "https://www.racgp.org.au/clinical-resources/clinical-guidelines",
      publisher: "RACGP",
      jurisdiction: "AU",
      publicationDate: "unknown",
      accessStatus: "public",
      topicIds: [],
      status: "inbox",
      readingState: "unread",
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null
    }
  ];

  const notes = [
    {
      id: "sample-note-1",
      sourceId: "sample-src-mbs",
      topicId: "topic-medicare",
      kind: "note",
      text: "Sample note: Bookmark specific MBS item pages here as you encounter billing questions in clinic. (Replace or clear sample data before real study.)",
      createdAt: now,
      updatedAt: now
    },
    {
      id: "sample-note-2",
      sourceId: "sample-src-ajgp",
      topicId: "topic-thyroid",
      kind: "pearl",
      text: "Sample clinical pearl placeholder: Use this space for your own takeaway points when reading AJGP thyroid or diabetes articles.",
      createdAt: now,
      updatedAt: now
    },
    {
      id: "sample-note-3",
      sourceId: "sample-src-etg",
      topicId: "topic-diabetes",
      kind: "note",
      text: "Sample note: Subscription source — opens in a new tab using your own eTG login. Never paste copyrighted full text.",
      createdAt: now,
      updatedAt: now
    }
  ];

  return { topics, sources, notes };
}
