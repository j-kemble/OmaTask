import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material
import QtQuick.Layouts

Popup {
    id: popup
    modal: false
    focus: true
    padding: 12
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

    property string selectedDate: ""
    property bool rightToLeft: Qt.application.layoutDirection === Qt.RightToLeft
    signal datePicked(string dateString)

    property int viewYear: new Date().getFullYear()
    property int viewMonth: new Date().getMonth() + 1

    onAboutToShow: {
        var base = selectedDate.length === 10 ? selectedDate : backend.todayDateString()
        var parts = base.split("-")
        if (parts.length === 3) {
            viewYear = parseInt(parts[0], 10) || new Date().getFullYear()
            viewMonth = parseInt(parts[1], 10) || (new Date().getMonth() + 1)
        }
    }

    function shiftMonth(delta) {
        var m = viewMonth + delta
        var y = viewYear
        while (m < 1) { m += 12; y -= 1 }
        while (m > 12) { m -= 12; y += 1 }
        if (y >= 1970) {
            viewYear = y
            viewMonth = m
        }
    }

    background: Rectangle {
        color: theme.background
        border.color: theme.colors.selection
        border.width: 1
        radius: theme.radius
    }

    contentItem: ColumnLayout {
        implicitWidth: 256
        spacing: 8
        LayoutMirroring.enabled: popup.rightToLeft
        LayoutMirroring.childrenInherit: true

        RowLayout {
            Layout.fillWidth: true
            spacing: 4

            SafeLabel {
                Layout.fillWidth: true
                text: {
                    const _lang = translator.language
                    return backend.monthLabel(popup.viewYear, popup.viewMonth)
                }
                font.bold: true
                font.pixelSize: 13
            }
            ToolButton {
                text: "<"
                implicitWidth: 28
                implicitHeight: 28
                focusPolicy: Qt.NoFocus
                onClicked: popup.shiftMonth(-1)
            }
            ToolButton {
                text: ">"
                implicitWidth: 28
                implicitHeight: 28
                focusPolicy: Qt.NoFocus
                onClicked: popup.shiftMonth(1)
            }
        }

        GridLayout {
            Layout.fillWidth: true
            columns: 7
            rowSpacing: 2
            columnSpacing: 2

            Repeater {
                model: [qsTr("M"), qsTr("T"), qsTr("W"), qsTr("Th"), qsTr("F"), qsTr("Sa"), qsTr("Su")]
                delegate: SafeLabel {
                    required property string modelData
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignHCenter
                    text: modelData
                    font.pixelSize: 11
                    color: theme.colors.muted
                }
            }

            Repeater {
                model: backend.calendarDays(popup.viewYear, popup.viewMonth)
                delegate: Rectangle {
                    required property var modelData
                    readonly property bool isSelected: modelData.key === popup.selectedDate
                    readonly property bool isToday: modelData.key === backend.todayDateString()
                    Layout.fillWidth: true
                    Layout.preferredHeight: 28
                    radius: Math.min(4, theme.radius)
                    color: isSelected ? theme.accent : (dayMouse.containsMouse ? theme.colors.selection : "transparent")
                    border.width: isToday && !isSelected ? 1 : 0
                    border.color: theme.colors.selection
                    opacity: modelData.valid ? (modelData.inMonth ? 1.0 : 0.45) : 0.25

                    SafeLabel {
                        anchors.centerIn: parent
                        text: String(modelData.day)
                        font.pixelSize: 12
                        color: isSelected ? theme.accentForeground : theme.foreground
                    }

                    MouseArea {
                        id: dayMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        enabled: modelData.valid
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            popup.datePicked(modelData.key)
                            popup.close()
                        }
                    }
                }
            }
        }

        Flow {
            Layout.fillWidth: true
            spacing: 6

            Button {
                text: qsTr("Today")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: { popup.datePicked(backend.todayDateString()); popup.close() }
            }
            Button {
                text: qsTr("Tomorrow")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: { popup.datePicked(backend.addDaysToToday(1)); popup.close() }
            }
            Button {
                text: qsTr("Next week")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: { popup.datePicked(backend.addDaysToToday(7)); popup.close() }
            }
            Button {
                visible: popup.selectedDate !== ""
                text: qsTr("Clear")
                flat: true
                focusPolicy: Qt.NoFocus
                Material.roundedScale: theme.radius
                onClicked: { popup.datePicked(""); popup.close() }
            }
        }
    }
}
