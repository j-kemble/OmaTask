.pragma library

// Parsing for the `summary` events of `omatask watch --summary`. Nothing here
// touches the UI; BarWidget.qml decides what to show.

var MAX_LINE_LENGTH = 65536
var MAX_COLUMNS = 12
var MAX_NAME_LEN = 40
var MAX_TONE_LEN = 20
var MAX_COUNT = 99999

function clampCount(value) {
  if (!Number.isFinite(value) || value < 0) return 0
  return Math.min(MAX_COUNT, Math.floor(value))
}

function sanitizeText(value, maxLen) {
  if (typeof value !== "string") return ""
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen).replace(/[\uD800-\uDBFF]$/, "")
}

// Returns {open, overdue, dueToday, columns: [{name, tone, done, count}]}
// for a `{"event":"summary","data":{...}}` line, or null for anything else.
function parseSummaryLine(line) {
  if (typeof line !== "string" || line.length === 0 || line.length > MAX_LINE_LENGTH) return null

  var parsed
  try {
    parsed = JSON.parse(line)
  } catch (e) {
    return null
  }
  if (!parsed || parsed.event !== "summary") return null

  var data = parsed.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return null

  var columns = []
  if (Array.isArray(data.columns)) {
    var limit = Math.min(MAX_COLUMNS, data.columns.length)
    for (var i = 0; i < limit; i++) {
      var c = data.columns[i]
      if (!c || typeof c !== "object" || Array.isArray(c)) continue
      columns.push({
        name: sanitizeText(c.name, MAX_NAME_LEN),
        tone: sanitizeText(c.tone, MAX_TONE_LEN),
        done: c.done === true,
        count: clampCount(c.count)
      })
    }
  }

  return {
    open: clampCount(data.open),
    overdue: clampCount(data.overdue),
    dueToday: clampCount(data.dueToday),
    columns: columns
  }
}

// Tones the theme does not name. Empty string means "use the muted colour".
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
