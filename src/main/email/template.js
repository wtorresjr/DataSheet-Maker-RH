// The email sent with a client's data sheet PDF. Same placeholder scheme as
// Data Auditor's report email (electron/email/template.ts there): {{name}}
// is filled per recipient, and a "[[key: ...]]" block is kept only when that
// value is non-empty, joined to the sentence before it.

const SUBJECT_TEMPLATE = "Updated Data Sheet — Client {{client_initials}}";

const BODY_TEMPLATE = `Hi {{staff_first_name}},

Attached is the updated data sheet for {{client_initials}}, built directly from the client's current treatment plan in Raven. Please print it and use it for your upcoming sessions in place of any older copy.[[summary: It covers {{summary}}.]]

If anything on the sheet looks wrong, such as a missing program, a target that has been mastered, or the wrong number of trials, let me know and I'll update it.

Thank you,

{{sender_name}}
{{sender_title}}`;

function fill(text, v) {
  return text.replace(/\{\{(\w+)\}\}/g, (whole, key) => (typeof v[key] === "string" ? v[key] : whole));
}

// v: { staff_first_name, client_initials, summary, sender_name, sender_title }
function renderEmail(v) {
  const body = BODY_TEMPLATE.replace(/\[\[(\w+): ([\s\S]*?)\]\]/g, (_m, key, inner) =>
    v[key] ? ` ${inner}` : "",
  );
  return {
    subject: fill(SUBJECT_TEMPLATE, v),
    // A blank title must not leave a dangling empty line under the name.
    body: fill(body, v).replace(/\n+$/, ""),
  };
}

module.exports = { renderEmail, SUBJECT_TEMPLATE, BODY_TEMPLATE };
