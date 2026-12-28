// omatask-app — standalone Omarchy Qt Quick client for the OmaTask board.

#include <QGuiApplication>
#include <QIcon>
#include <QKeySequence>
#include <QProcess>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QStandardPaths>
#include <QTimer>
#include <QUrl>

#include "backend.h"
#include "singleinstance.h"
#include "theme.h"
#include "translator.h"

namespace {

QString parseStartupCommand(const QStringList &args) {
    if (args.size() <= 1)
        return "show";
    const QString cmd = args[1];
    if (cmd == "toggle")
        return "toggle";
    if (cmd == "new")
        return "new";
    if (cmd == "task" && args.size() >= 3)
        return "task:" + args[2];
    return "show";
}

void bringToFront(QQuickWindow *window) {
    if (!window)
        return;
    window->show();
    window->raise();
    window->requestActivate();
    if (!qEnvironmentVariableIsEmpty("OMARCHY_LOOK_SCREENSHOT"))
        return;
    if (!qEnvironmentVariableIsEmpty("HYPRLAND_INSTANCE_SIGNATURE")) {
        const QString hyprctl = QStandardPaths::findExecutable("hyprctl");
        if (!hyprctl.isEmpty()) {
            // Omarchy's Hyprland uses a Lua config, where dispatch expects a Lua expression;
            // fall back to classic Hyprland syntax on older configs.
            auto *proc = new QProcess(window);
            QObject::connect(proc, &QProcess::finished, proc,
                             [proc, hyprctl](int exitCode, QProcess::ExitStatus status) {
                                 const QString out =
                                     QString::fromUtf8(proc->readAllStandardOutput() + proc->readAllStandardError());
                                 if (exitCode != 0 || status != QProcess::NormalExit
                                     || out.contains("error", Qt::CaseInsensitive)
                                     || out.contains("expected", Qt::CaseInsensitive)
                                     || out.contains("unknown", Qt::CaseInsensitive)) {
                                     QProcess::startDetached(hyprctl,
                                                             {"dispatch", "focuswindow", "class:^(omatask-app)$"});
                                 }
                                 proc->deleteLater();
                             });
            proc->start(hyprctl, {"dispatch", R"(hl.dsp.focus({ window = "class:^(omatask-app)$" }))"});
        }
    }
}

} // namespace

int main(int argc, char *argv[]) {
    QGuiApplication app(argc, argv);
    app.setApplicationName("omatask-app");
    app.setApplicationVersion("0.1.0");

    // Matches the window to omatask-app.desktop, so the compositor (Wayland
    // app_id) and launcher pick up the installed icon.
    app.setDesktopFileName("omatask-app");
    app.setWindowIcon(QIcon::fromTheme("omatask-app", QIcon(":/omatask-app.svg")));

    const QString startupCommand = parseStartupCommand(app.arguments());
    const QString lookShot = qEnvironmentVariable("OMARCHY_LOOK_SCREENSHOT");

    SingleInstance instance;
    if (lookShot.isEmpty()) {
        if (instance.tryForward(startupCommand))
            return 0;
        if (!instance.listen()) {
            // Another start may have been first by a moment. If so, it takes the command.
            if (instance.tryForward(startupCommand))
                return 0;
            qWarning("Could not listen for other starts of omatask-app, so each opens its own window");
        }
    }

    QQuickStyle::setStyle("Material");

    Translator translator;
    app.installTranslator(&translator);

    Theme theme;
    Backend backend;
    backend.start();

    QQmlApplicationEngine engine;
    QObject::connect(&translator, &Translator::changed, &engine, &QQmlEngine::retranslate);
    engine.rootContext()->setContextProperty("translator", &translator);
    engine.rootContext()->setContextProperty("theme", &theme);
    engine.rootContext()->setContextProperty("backend", &backend);
    engine.load(QUrl("qrc:/Main.qml"));
    if (engine.rootObjects().isEmpty())
        return 1;

    auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());

    QObject::connect(&app, &QCoreApplication::aboutToQuit, &backend, &Backend::stop);
    QObject::connect(&instance, &SingleInstance::commandReceived, &backend, &Backend::handleCommand);
    QObject::connect(&backend, &Backend::showWindowRequested, &app, [window] { bringToFront(window); });
    QObject::connect(&backend, &Backend::toggleWindowRequested, &app, [window] {
        if (!window)
            return;
        if (window->isVisible() && window->isActive())
            window->hide();
        else
            bringToFront(window);
    });

    if (startupCommand != "show" && startupCommand != "toggle")
        QTimer::singleShot(0, &backend, [&backend, startupCommand] { backend.handleCommand(startupCommand); });

    // `omarchy agent look app` runs the app offscreen with these set.
    if (!lookShot.isEmpty()) {
        const QStringList size = qEnvironmentVariable("OMARCHY_LOOK_SIZE").split('x');
        if (window && size.size() == 2)
            window->resize(size[0].toInt(), size[1].toInt());
        const QStringList keys = qEnvironmentVariable("OMARCHY_LOOK_KEYS").split(' ', Qt::SkipEmptyParts);
        for (int i = 0; i < keys.size(); ++i) {
            QTimer::singleShot(800 + i * 300, &app, [&engine, key = QKeySequence(keys[i])] {
                for (QObject *shortcut : engine.rootObjects().constFirst()->findChildren<QObject *>()) {
                    if (qstrcmp(shortcut->metaObject()->className(), "QQuickShortcut") == 0
                        && shortcut->property("enabled").toBool()
                        && QKeySequence(shortcut->property("sequence").toString()) == key) {
                        QMetaObject::invokeMethod(shortcut, "activated");
                        break;
                    }
                }
            });
        }
        const int delay = qEnvironmentVariableIsSet("OMARCHY_LOOK_DELAY_MS")
                              ? qEnvironmentVariableIntValue("OMARCHY_LOOK_DELAY_MS")
                              : 1500;
        QTimer::singleShot(800 + keys.size() * 300 + delay, &app, [window, lookShot] {
            if (window)
                window->grabWindow().save(lookShot);
            QCoreApplication::quit();
        });
    }

    return app.exec();
}
