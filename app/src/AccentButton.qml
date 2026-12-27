import QtQuick
import QtQuick.Controls
import QtQuick.Controls.Material

// Highlighted button with explicit accent fill and WCAG-contrasted caption.
Button {
    id: control
    highlighted: true
    Material.roundedScale: theme.radius
    focusPolicy: Qt.NoFocus
    leftPadding: 14
    rightPadding: 14
    topPadding: 6
    bottomPadding: 6
    implicitHeight: 34

    background: Rectangle {
        radius: Math.min(6, theme.radius)
        color: !control.enabled
            ? theme.colors.selection
            : (control.down ? Qt.darker(theme.accent, 1.12)
                            : (control.hovered ? Qt.lighter(theme.accent, 1.08) : theme.accent))
    }

    font.weight: Font.Medium

    contentItem: Label {
        text: control.text
        textFormat: Text.PlainText
        font: control.font
        color: control.enabled ? theme.accentForeground : theme.colors.muted
        horizontalAlignment: Text.AlignHCenter
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
}
