import QtQuick
import QtQuick.Controls

// Always PlainText so untrusted agent/CLI text can never inject rich text or load images.
Label {
    textFormat: Text.PlainText
}
