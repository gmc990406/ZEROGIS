cmake_minimum_required(VERSION 3.21)
project(ZerogisQgisEdit LANGUAGES CXX)

set(qgis_prefix "${QGIS_SDK_ROOT}/apps/qgis-ltr")
find_path(qgis_include qgsapplication.h PATHS "${qgis_prefix}/include" NO_DEFAULT_PATH REQUIRED)
find_library(qgis_core NAMES qgis_core PATHS "${qgis_prefix}/lib" NO_DEFAULT_PATH REQUIRED)
find_package(Qt5 5.15.13 EXACT CONFIG REQUIRED COMPONENTS Core Widgets Xml Network
  PATHS "${QGIS_SDK_ROOT}/apps/Qt5/lib/cmake/Qt5" NO_DEFAULT_PATH)

add_executable(zerogis_qgis_edit edit_rows.cpp)
target_compile_features(zerogis_qgis_edit PRIVATE cxx_std_17)
target_compile_definitions(zerogis_qgis_edit PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _USE_MATH_DEFINES)
target_compile_options(zerogis_qgis_edit PRIVATE $<$<CXX_COMPILER_ID:MSVC>:/utf-8>)
target_include_directories(zerogis_qgis_edit PRIVATE "${qgis_include}")
target_link_libraries(zerogis_qgis_edit PRIVATE "${qgis_core}" Qt5::Core Qt5::Widgets Qt5::Xml Qt5::Network)
