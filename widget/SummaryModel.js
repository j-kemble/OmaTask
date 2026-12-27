.pragma library

var MAX_LINE_BYTES = 65536
var MAX_COLUMNS = 12
var MAX_NAME_LEN = 40
var MAX_COUNT = 99999

function clampCount(value) {
  var n = Number(value)
  if (!isFinite(n) || n < 0) return 0
  return Math.min(MAX_COUNT, Math.floor(n))
}

function sanitizeText(value, maxLen) {
  var s = String(value === null || value === undefined ? "" : value)
  s = s.replace(/[\r\n\t]+/g, " ").trim()
  if (maxLen > 0 && s.length > maxLen) s = s.slice(0, maxLen)
  return s
}

// Neutralize HTML/QML rich-text markup before passing text to any shared
// component (such as WidgetButton.tooltipText) whose Text format we don't own.
function neutralizeMarkup(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function parseSummaryLine(line) {
  if (typeof line !== "string") return null
  var trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_LINE_BYTES) return null

  var parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch (e) {
    return null
  }
  if (!parsed || typeof parsed !== "object") return null

  var data = parsed
  if (parsed.event !== undefined) {
    if (parsed.event !== "summary") return null
    data = parsed.data
  }
  if (!data || typeof data !== "object") return null

  var cols = []
  if (Array.isArray(data.columns)) {
    var limit = Math.min(MAX_COLUMNS, data.columns.length)
    for (var i = 0; i < limit; i++) {
      var c = data.columns[i]
      if (!c || typeof c !== "object") continue
      cols.push({
        id: sanitizeText(c.id, MAX_NAME_LEN),
        name: sanitizeText(c.name, MAX_NAME_LEN),
        tone: sanitizeText(c.tone, 20),
        done: Boolean(c.done),
        count: clampCount(c.count)
      })
    }
  }

  return {
    revision: clampCount(data.revision),
    open: clampCount(data.open),
    overdue: clampCount(data.overdue),
    dueToday: clampCount(data.dueToday),
    columns: cols
  }
}

function toneHex(tone) {
  switch (tone) {
    case "danger": return "#f7768e"
    case "warning": return "#e0af68"
    case "success": return "#9ece6a"
    case "orange": return "#fb923c"
    case "yellow": return "#facc15"
    case "lime": return "#a3e635"
    case "teal": return "#2dd4bf"
    case "blue": return "#60a5fa"
    case "indigo": return "#818cf8"
    case "purple": return "#c084fc"
    case "pink": return "#f472b6"
    case "brown": return "#b98a62"
    default: return ""
  }
}
