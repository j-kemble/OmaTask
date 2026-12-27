cmake_minimum_required(VERSION 3.21)
project(taskview-app LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(Qt6 REQUIRED COMPONENTS Core Gui Network Qml Quick QuickControls2 DBus Test)

# Everything but main.cpp, shared by the app and the tests, so each source
# compiles once and a new file in src/ needs no line here.
file(GLOB taskview-app_sources CONFIGURE_DEPENDS src/*.cpp src/*.h)
list(REMOVE_ITEM taskview-app_sources ${CMAKE_SOURCE_DIR}/src/main.cpp)
add_library(taskview-app_core STATIC ${taskview-app_sources})
target_include_directories(taskview-app_core PUBLIC src)
target_link_libraries(taskview-app_core PUBLIC
  Qt6::Core Qt6::Gui Qt6::Network Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::DBus)
target_compile_options(taskview-app_core PUBLIC -Wall -Wextra)

add_executable(taskview-app src/main.cpp src/resources.qrc)
target_link_libraries(taskview-app PRIVATE taskview-app_core)

# The tests load the real Main.qml, so they carry the resources too.
enable_testing()
add_executable(taskview-app_tests tests/taskview-app_tests.cpp src/resources.qrc)
target_link_libraries(taskview-app_tests PRIVATE taskview-app_core Qt6::Test)
add_test(NAME taskview-app_tests COMMAND taskview-app_tests)
set_tests_properties(taskview-app_tests PROPERTIES ENVIRONMENT QT_QPA_PLATFORM=offscreen)

# `cmake --install build --prefix ~/.local` puts the app in the launcher
# before it is packaged; a package installs the same files under /usr.
include(GNUInstallDirs)
install(TARGETS taskview-app RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
install(FILES share/taskview-app.desktop DESTINATION ${CMAKE_INSTALL_DATADIR}/applications)
install(FILES share/taskview-app.svg DESTINATION ${CMAKE_INSTALL_DATADIR}/icons/hicolor/scalable/apps)
install(FILES LICENSE DESTINATION ${CMAKE_INSTALL_DATADIR}/licenses/taskview-app)
