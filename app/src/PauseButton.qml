import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material

Button {
    id: control

    property bool paused: false
    property bool compact: true

    signal pauseToggled()

    focusPolicy: Qt.NoFocus
    flat: control.compact
    Material.roundedScale: theme.radius
    font.weight: Font.Medium
    padding: control.compact ? 0 : 6
    leftPadding: control.compact ? 0 : 12
    rightPadding: control.compact ? 0 : 12
    implicitWidth: control.compact ? 24 : (implicitContentWidth + leftPadding + rightPadding)
    implicitHeight: control.compact ? 22 : 34

    ToolTip.visible: hovered && control.compact
    ToolTip.text: control.paused ? qsTr("Resume task") : qsTr("Save for later")

    onClicked: control.pauseToggled()

    background: Rectangle {
        radius: control.compact ? Math.min(4, theme.radius) : Math.min(6, theme.radius)
        border.width: control.compact ? 0 : 1
        border.color: control.enabled
            ? (control.paused ? theme.accent : theme.colors.selection)
            : Qt.rgba(theme.colors.selection.r, theme.colors.selection.g, theme.colors.selection.b, 0.5)
        color: control.compact
            ? (control.enabled && (control.down || control.hovered)
                ? Qt.rgba(theme.colors.selection.r, theme.colors.selection.g, theme.colors.selection.b, control.down ? 0.9 : 0.65)
                : "transparent")
            : (!control.enabled
                ? "transparent"
                : (control.down
                    ? theme.colors.selection
                    : (control.hovered
                        ? Qt.tint(theme.background, Qt.rgba(theme.foreground.r, theme.foreground.g, theme.foreground.b, 0.08))
                        : "transparent")))
    }

    contentItem: Item {
        implicitWidth: control.compact ? 14 : fullLabel.implicitWidth
        implicitHeight: control.compact ? 14 : fullLabel.implicitHeight

        Row {
            anchors.centerIn: parent
            spacing: 3
            visible: control.compact && !control.paused

            Rectangle {
                width: 2
                height: 10
                radius: 1
                color: control.enabled ? theme.foreground : theme.colors.muted
            }
            Rectangle {
                width: 2
                height: 10
                radius: 1
                color: control.enabled ? theme.foreground : theme.colors.muted
            }
        }

        SafeLabel {
            anchors.centerIn: parent
            visible: control.compact && control.paused
            text: "\u25B8"
            font.pixelSize: 13
            color: control.enabled ? theme.accent : theme.colors.muted
        }

        SafeLabel {
            id: fullLabel
            anchors.fill: parent
            visible: !control.compact
            text: control.paused ? qsTr("Resume") : qsTr("Save for later")
            font: control.font
            color: control.enabled ? (control.paused ? theme.accent : theme.foreground) : theme.colors.muted
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
        }
    }
}
