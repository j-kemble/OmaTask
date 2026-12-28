import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "SummaryModel.js" as SummaryModel

BarWidget {
  id: root
  moduleName: "omatask.bar"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  property bool serviceOnline: false
  property int openCount: 0
  property int overdueCount: 0
  property int dueTodayCount: 0
  property bool popupOpen: false
  property int reconnectBackoffMs: 1000

  // One row per board column. Rows are updated in place, so a changed count
  // repaints one label instead of rebuilding every row's delegate.
  ListModel {
    id: columnModel
  }

  function syncColumns(columns) {
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]
      const row = { name: c.name, tone: c.tone, done: c.done, taskCount: c.count }
      if (i < columnModel.count) columnModel.set(i, row)
      else columnModel.append(row)
    }
    if (columnModel.count > columns.length)
      columnModel.remove(columns.length, columnModel.count - columns.length)
  }

  function close() {
    popupOpen = false
  }

  function runApp(arg) {
    root.popupOpen = false
    if (!root.bar) return
    if (arg === "new")
      root.bar.run("PATH=\"$HOME/.local/bin:$PATH\" omatask-app new")
    else
      root.bar.run("PATH=\"$HOME/.local/bin:$PATH\" omatask-app toggle")
  }

  function handleSummaryLine(line) {
    var summary = SummaryModel.parseSummaryLine(line)
    if (!summary) return
    root.serviceOnline = true
    root.reconnectBackoffMs = 1000
    root.openCount = summary.open
    root.overdueCount = summary.overdue
    root.dueTodayCount = summary.dueToday
    root.syncColumns(summary.columns)
  }

  function toneColor(tone) {
    if (tone === "accent") return Commons.Color.accent
    var hex = SummaryModel.toneHex(tone)
    return hex !== "" ? hex : Commons.Color.muted
  }

  readonly property string barText: {
    if (!root.serviceOnline) return "\u{F0132}"
    var openStr = Commons.I18n.formatNumber(root.openCount)
    if (root.overdueCount > 0)
      return "\u{F0132} " + openStr + "!"
    return "\u{F0132} " + openStr
  }

  // Omarchy's plugins/bar/Bar.qml renders WidgetButton tooltips as Text.PlainText.
  // The tooltip contains only translated UI strings and formatted counts.
  readonly property string barTooltip: {
    if (!root.serviceOnline)
      return strings.t("tooltip.offline")
    var parts = [strings.tn("summary.open", root.openCount).arg(Commons.I18n.formatNumber(root.openCount))]
    if (root.overdueCount > 0)
      parts.push(strings.tn("summary.overdue", root.overdueCount).arg(Commons.I18n.formatNumber(root.overdueCount)))
    if (root.dueTodayCount > 0)
      parts.push(strings.tn("summary.dueToday", root.dueTodayCount).arg(Commons.I18n.formatNumber(root.dueTodayCount)))
    return parts.join(" · ")
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  property bool destroying: false

  Component.onDestruction: {
    destroying = true
    reconnectTimer.stop()
    watchProc.running = false
  }

  Process {
    id: watchProc
    command: ["sh", "-c", "PATH=\"$HOME/.local/bin:$PATH\" exec omatask watch --summary"]
    running: true
    stdout: SplitParser {
      onRead: function(line) {
        root.handleSummaryLine(line)
      }
    }
    onExited: function() {
      if (root.destroying) return
      root.serviceOnline = false
      reconnectTimer.interval = root.reconnectBackoffMs
      root.reconnectBackoffMs = Math.min(15000, root.reconnectBackoffMs * 2)
      reconnectTimer.restart()
    }
  }

  Timer {
    id: reconnectTimer
    repeat: false
    onTriggered: {
      if (!root.destroying && !watchProc.running)
        watchProc.running = true
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.barText
    active: root.serviceOnline && root.overdueCount > 0
    tooltipText: root.barTooltip
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        root.runApp("toggle")
      } else if (mouseButton === Qt.MiddleButton) {
        root.runApp("new")
      } else {
        root.popupOpen = !root.popupOpen
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(260))
    contentHeight: popup.fittedContentHeight(popupColumn.implicitHeight)

    Column {
      id: popupColumn
      width: parent.width
      spacing: Style.space(8)

      // Header row
      Row {
        width: parent.width
        spacing: Style.space(8)

        Text {
          textFormat: Text.PlainText
          text: strings.t("title")
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.subtitle
          font.bold: true
          width: parent.width - statusBadge.implicitWidth - parent.spacing
          elide: Text.ElideRight
          anchors.verticalCenter: parent.verticalCenter
        }

        Text {
          id: statusBadge
          textFormat: Text.PlainText
          text: root.serviceOnline
            ? strings.tn("summary.open", root.openCount).arg(Commons.I18n.formatNumber(root.openCount))
            : strings.t("status.offline")
          color: !root.serviceOnline || root.overdueCount > 0
            ? Commons.Color.urgent
            : Commons.Color.muted
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          anchors.verticalCenter: parent.verticalCenter
        }
      }

      // Overdue / due today callout
      Text {
        visible: root.serviceOnline && (root.overdueCount > 0 || root.dueTodayCount > 0)
        width: parent.width
        textFormat: Text.PlainText
        text: {
          var parts = []
          if (root.overdueCount > 0)
            parts.push(strings.tn("summary.overdue", root.overdueCount).arg(Commons.I18n.formatNumber(root.overdueCount)))
          if (root.dueTodayCount > 0)
            parts.push(strings.tn("summary.dueToday", root.dueTodayCount).arg(Commons.I18n.formatNumber(root.dueTodayCount)))
          return parts.join(" · ")
        }
        color: root.overdueCount > 0 ? Commons.Color.urgent : Commons.Color.accent
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        wrapMode: Text.Wrap
      }

      // Offline explanation
      Text {
        visible: !root.serviceOnline
        width: parent.width
        textFormat: Text.PlainText
        text: strings.t("offline.detail")
        color: Commons.Color.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.body
        wrapMode: Text.Wrap
      }

      // Column breakdown
      Column {
        visible: root.serviceOnline && columnModel.count > 0
        width: parent.width
        spacing: Style.space(4)

        Repeater {
          model: columnModel
          delegate: Row {
            required property string name
            required property string tone
            required property bool done
            required property int taskCount
            width: parent ? parent.width : 0
            spacing: Style.space(8)

            Rectangle {
              width: Style.space(8)
              height: Style.space(8)
              radius: Style.space(4)
              color: root.toneColor(tone)
              anchors.verticalCenter: parent.verticalCenter
            }

            Text {
              textFormat: Text.PlainText
              text: name
              color: done ? Commons.Color.muted : Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.body
              width: Math.max(0, parent.width - Style.space(8) - colCountText.implicitWidth - parent.spacing * 2)
              elide: Text.ElideRight
              anchors.verticalCenter: parent.verticalCenter
            }

            Text {
              id: colCountText
              textFormat: Text.PlainText
              text: Commons.I18n.formatNumber(taskCount)
              color: Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.body
              anchors.verticalCenter: parent.verticalCenter
            }
          }
        }
      }

      // Separator
      Rectangle {
        width: parent.width
        height: 1
        color: Commons.Color.popups.border
        opacity: 0.4
      }

      // Action buttons
      Row {
        width: parent.width
        spacing: Style.space(8)

        Button {
          width: (parent.width - parent.spacing) / 2
          text: strings.t("action.openBoard")
          bordered: true
          onClicked: root.runApp("toggle")
        }

        Button {
          width: (parent.width - parent.spacing) / 2
          text: strings.t("action.newTask")
          bordered: true
          selected: true
          onClicked: root.runApp("new")
        }
      }
    }
  }
}
