// All publisher content stays text. Only the local proxy may serve reviewed files.
const $ = (selector) => document.querySelector(selector);
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const filter = $("#filter");
const search = $("#search");
const message = $("#message");
const dialog = $("dialog");
const queue = $("#items");
const review = $("#review");
const workspace = $("#workspace");
let items = [];
let selected;
let busy = false;

const title = (item) =>
  item.release?.extension.meta.translations.en.title ?? item.id;
const date = (time) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const asset = (item, url) =>
  "/api/registry/asset?" + new URLSearchParams({ submissionId: item.id, url });
const status = {
  pending: "Pending review",
  publishing: "Publishing",
  approved: "Published",
  unlisted: "Unlisted",
  builtin: "Built-in",
  rejected: "Rejected",
};

function icon(item) {
  const url = item.release?.extension.meta.icon;
  if (url) {
    const image = element("img");
    image.alt = "";
    image.src = asset(item, url);
    image.loading = "lazy";
    return image;
  }
  const initials = title(item)
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("");
  const mark = element("span", initials.toUpperCase(), "initials");
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

function releaseLabel({ publisherId, releaseId }) {
  return publisherId + " · " + releaseId.slice(0, 12);
}
function needsReview(item) {
  return item.state === "pending" || item.state === "publishing";
}
function matchingItems() {
  const query = search.value.trim().toLowerCase();
  return items.filter((item) => {
    const visible =
      filter.value === "all" ||
      item.state === filter.value ||
      (filter.value === "pending" && needsReview(item));
    const release = item.release;
    return (
      visible &&
      [
        item.id,
        title(item),
        release?.publisherId,
        release?.id,
        release?.releaseId,
      ].some((value) => value?.toLowerCase().includes(query))
    );
  });
}
function showList() {
  const matches = matchingItems();
  queue.replaceChildren();
  if (!matches.length) {
    queue.append(
      element(
        "p",
        search.value.trim()
          ? "No matches. Try a different search."
          : "No items in this view."
      )
    );
  }
  for (const item of matches) {
    const button = element("button");
    const label = element("span");
    label.append(element("strong", title(item)));
    const meta = item.release?.extension.meta;
    const caption = item.retry ? "Retry needed" : status[item.state];
    const labelText =
      item.state === "pending" && filter.value !== "all" && !item.retry
        ? item.live
          ? "Update"
          : "New release"
        : caption;
    label.append(
      element("small", meta ? meta.version + " · " + labelText : labelText)
    );
    if (item.release)
      label.append(element("small", releaseLabel(item.release)));
    button.append(icon(item), label);
    if (selected === item) button.setAttribute("aria-current", "true");
    button.onclick = () => {
      select(item);
      workspace.classList.add("detail");
      $("h2").focus();
    };
    queue.append(button);
  }
}

function row(list, name, value) {
  list.append(element("dt", name), element("dd", value));
}

function compare(meta, current) {
  $("#current").textContent = current
    ? "Live · " + current.version
    : "No live version";
  $("#candidate").textContent = "Review · " + meta.version;
  for (const [label, key] of [
    ["Required", "permissions"],
    ["Optional", "optionalPermissions"],
    ["Network", "network"],
    ["Dependencies", "dependencies"],
  ]) {
    const tr = element("tr");
    const th = element("th", label);
    th.scope = "row";
    tr.append(th);
    const before = current?.[key] ?? [];
    const after = meta[key] ?? [];
    if (key === "dependencies" && !before.length && !after.length) continue;
    for (const values of [before, after]) {
      const cell = element("td", values.length ? undefined : "None");
      for (const value of values) {
        if (!before.includes(value))
          cell.append(element("ins", "+\u00a0" + value));
        else if (!after.includes(value))
          cell.append(element("del", "−\u00a0" + value));
        else cell.append(element("span", value));
      }
      tr.append(cell);
    }
    $("tbody").append(tr);
  }
}

function releaseDetails(item) {
  const { extension, publisherId, releaseId } = item.release;
  const meta = extension.meta;
  $("#description").textContent = meta.translations.en.description;
  row($("#origin"), "Publisher", publisherId);
  row($("#origin"), "Source", item.source);
  row($("#origin"), "Submitted", date(item.createdAt));
  compare(meta, item.live?.extension.meta);
  const fields = $("#manifest dl");
  row(fields, "Submission", item.id);
  row(fields, "Release", releaseId);
  row(fields, "Integrity", meta.integrity);
  const link = element("a", "Read archived bundle");
  link.href = asset(item, extension.url);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  fields.after(link);
  $("#manifest pre").textContent = JSON.stringify(extension, null, 2);
  const media = $("#media");
  for (const shot of meta.screenshots ?? []) {
    const img = element("img");
    img.src = asset(item, shot.src);
    img.alt = meta.translations.en[shot.caption] || "Extension screenshot";
    img.loading = "lazy";
    media.append(img);
  }
  for (const [language, copy] of Object.entries(meta.translations)) {
    const block = element("div");
    block.setAttribute("dir", "auto");
    block.lang = language;
    block.append(
      element("strong", language + " · " + copy.title),
      element("p", copy.description)
    );
    media.append(block);
  }
}

function translation(locale = "", copy = "") {
  const line = element("div", undefined, "translation");
  const language = element("input");
  language.value = locale;
  language.readOnly = locale === "en";
  language.required = true;
  language.setAttribute("aria-label", "Language code");
  language.placeholder = "es";
  language.pattern = "[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*";
  const text = element("input");
  text.value = copy;
  text.required = true;
  text.setAttribute("aria-label", "Promotional copy");
  text.placeholder = "Promotional copy";
  line.append(language, text);
  if (!language.readOnly) {
    const remove = element("button", "Remove");
    remove.type = "button";
    remove.onclick = () => {
      line.remove();
      $("#add").focus();
    };
    line.append(remove);
  }
  $("#copy").append(line);
  return language;
}

function setupEditorial(item) {
  const fields = $("#review form").elements;
  fields.category.value = item.editorial?.category ?? item.category ?? "other";
  const feature = item.editorial?.feature;
  const toggle = () => {
    $("#promotion").disabled = $("#promotion").hidden = !fields.feature.checked;
  };
  fields.feature.checked = !!feature;
  fields.feature.onchange = toggle;
  toggle();
  fields.rank.value = feature?.rank ?? 1;
  fields.artwork.value = feature?.artwork ?? "";
  for (const [locale, text] of Object.entries(feature?.copy ?? { en: "" }))
    translation(locale, text);
  $("#add").onclick = () => translation().focus();
}

function editorial() {
  const form = $("#review form");
  const fields = form.elements;
  const result = { category: fields.category.value };
  if (fields.feature.checked) {
    const copy = Object.create(null);
    for (const line of $("#copy").children) {
      const [language, text] = line.querySelectorAll("input");
      language.setCustomValidity(
        Object.hasOwn(copy, language.value)
          ? "Use a different language code."
          : ""
      );
      text.setCustomValidity(
        text.value.trim() ? "" : "Enter promotional copy."
      );
      copy[language.value] = text.value.trim();
    }
    result.feature = {
      rank: fields.rank.valueAsNumber,
      artwork: fields.artwork.value,
      copy,
    };
  }
  return form.reportValidity() ? result : null;
}

const actions = {
  approve: ["Approve release", "Readers will be able to install this release."],
  reject: [
    "Reject release",
    "The publisher will receive your feedback. Any live release stays available.",
  ],
  unlist: [
    "Unlist",
    "This removes the listing from discovery. Existing installations stay available.",
  ],
  curate: ["Save listing", "These changes will appear in the public store."],
};

function decisionDraft(item, action) {
  if (item.retry) return item.retry;
  const draft = {
    decisionId: crypto.randomUUID(),
    ...(item.release ? { submissionId: item.id } : { builtinId: item.id }),
    revision: item.revision,
    action,
  };
  if (action === "approve" || action === "curate") {
    draft.editorial = editorial();
    if (!draft.editorial) return;
  }
  const notes = $("#private textarea").value.trim();
  if (notes) draft.notes = notes;
  return draft;
}

function resetConfirmation() {
  $("#confirm").onsubmit = null;
  $("#feedback textarea").value = "";
  $("#title").textContent = "";
  $("#confirmation-release").textContent = "";
}

function confirmDecision(item, action, button) {
  const body = decisionDraft(item, action);
  if (!body) return;
  const [label, effect] = actions[action];
  $("#title").textContent =
    label +
    " · " +
    title(item) +
    (item.release ? " " + item.release.extension.meta.version : "");
  $("#confirmation-release").textContent = item.release
    ? releaseLabel(item.release)
    : "";
  $("#effect").textContent = effect;
  const feedback = $("#feedback textarea");
  feedback.disabled = $("#feedback").hidden = action !== "reject";
  if (item.retry) feedback.value = body.feedback ?? "";
  feedback.readOnly = !!item.retry;
  feedback.setCustomValidity("");
  feedback.oninput = () => feedback.setCustomValidity("");
  $("#send").textContent = button.textContent;
  $("#send").className = button.className;
  $("#confirm").onsubmit = (event) => {
    event.preventDefault();
    if (action === "reject" && !item.retry) {
      if (!feedback.value.trim()) {
        feedback.setCustomValidity("Explain what the publisher should change.");
        feedback.reportValidity();
        return;
      }
      body.feedback = feedback.value.trim();
    }
    dialog.close();
    load(body);
  };
  dialog.showModal();
}

function decisionButton(item, action) {
  const button = element(
    "button",
    item.retry ? "Retry decision" : actions[action][0],
    action === "approve" || action === "curate" ? "primary" : "danger"
  );
  button.type = "button";
  button.onclick = () => confirmDecision(item, action, button);
  $("#actions").append(button);
}

function select(item) {
  resetConfirmation();
  selected = item;
  $("main").scrollTop = 0;
  review.replaceChildren();
  showList();
  if (!item) {
    review.append(element("p", "Select an extension to review."));
    return;
  }
  review.append($("#submission").content.cloneNode(true));
  $(".identity").prepend(icon(item));
  $("h2").textContent = title(item);
  $("#subtitle").textContent =
    status[item.state] +
    (item.release ? " · " + item.release.extension.meta.version : "");
  if (item.release) releaseDetails(item);
  else $("#release").hidden = true;
  showHistory(item.history);
  setupDecisionForm(item);
}

function showHistory(entries) {
  const history = $("#history");
  history.hidden = !entries?.length;
  for (const entry of entries ?? []) {
    history.append(
      element(
        "strong",
        actions[entry.action][0] +
          " · " +
          entry.reviewer +
          " · " +
          date(entry.at)
      )
    );
    if (entry.submissionId)
      history.append(element("small", "Submission " + entry.submissionId));
    if (entry.feedback)
      history.append(element("p", "Publisher feedback — " + entry.feedback));
    if (entry.notes)
      history.append(element("p", "Internal notes — " + entry.notes));
  }
}

function setupDecisionForm(item) {
  $("#review form").onsubmit = (event) => event.preventDefault();
  if (
    item.retry &&
    (item.retry.submissionId ?? item.retry.builtinId) !== item.id
  ) {
    $("#review form").hidden = true;
    review.append(
      element("p", "Another decision for this extension needs to finish first.")
    );
    return;
  }
  setupEditorial({
    ...item,
    editorial: item.retry?.editorial ?? item.editorial,
  });
  if (item.retry) {
    $("#review fieldset").disabled = true;
    $("#private textarea").value = item.retry.notes ?? "";
    $("#private textarea").readOnly = true;
    decisionButton(item, item.retry.action);
  } else if (item.state === "pending") {
    decisionButton(item, "reject");
    decisionButton(item, "approve");
  } else if (item.state === "approved" || item.state === "builtin") {
    if (item.release || item.editorial) decisionButton(item, "unlist");
    decisionButton(item, "curate");
  } else if (item.state === "unlisted") {
    decisionButton(item, "approve");
  } else $("#review form").hidden = true;
}

function firstMatch() {
  workspace.classList.remove("detail");
  select(matchingItems()[0]);
}

async function submitDecision(body) {
  try {
    const response = await fetch("/api/registry/decision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) return "revoked";
    const data = await response.json().catch(() => null);
    message.textContent =
      response.ok && data?.ok
        ? "Decision saved."
        : data?.error || "Decision failed.";
    if (response.status === 400 || response.status === 413) return "invalid";
  } catch {
    message.textContent =
      "Could not confirm the decision. Check its status before trying again.";
  }
  // A conflict or an ambiguous outcome requires a fresh revision.
  return "refresh";
}

async function refreshQueue() {
  const response = await fetch("/api/registry/queue", { cache: "no-store" });
  if (!response.ok) throw new Error();
  const data = await response.json();
  items = [
    ...data.items,
    ...data.builtins.map((item) => ({ ...item, state: "builtin" })),
  ];
  filter.options[0].textContent =
    "Pending review (" + items.filter(needsReview).length + ")";
  firstMatch();
}

function clearQueue() {
  resetConfirmation();
  items = [];
  selected = null;
  search.value = "";
  filter.options[0].textContent = "Pending review";
  queue.replaceChildren();
  review.replaceChildren();
  workspace.classList.remove("detail");
  message.textContent =
    "Unable to load the queue. Check your connection and review access, then refresh.";
}

async function load(body) {
  if (busy) return;
  busy = true;
  workspace.inert = true;
  $("#refresh").disabled = true;
  message.textContent = body ? "Saving decision…" : "Loading submissions…";
  try {
    if (body) {
      const result = await submitDecision(body);
      if (result === "revoked") return clearQueue();
      // Keep the selected form, including feedback in the closed dialog.
      if (result === "invalid") return;
    }
    await refreshQueue();
    if (!body) message.textContent = "";
  } catch {
    clearQueue();
  } finally {
    workspace.inert = false;
    $("#refresh").disabled = false;
    busy = false;
  }
}

$("#cancel").onclick = () => dialog.close();
$("#refresh").onclick = () => load();
$("#back").onclick = () => {
  workspace.classList.remove("detail");
  $('#items [aria-current="true"]')?.focus();
};
filter.onchange = firstMatch;
search.oninput = firstMatch;
load();
