cmake_minimum_required(VERSION 3.20)
project(ZerogisOpenFileGDB LANGUAGES CXX)
set(DRIVER "${GDAL_SOURCE}/ogr/ogrsf_frmts/openfilegdb")
file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/gdal_version_full")
configure_file("${GDAL_SDK}/include/gdal_version.h"
               "${CMAKE_CURRENT_BINARY_DIR}/gdal_version_full/gdal_version.h" COPYONLY)
add_library(zerogis_openfilegdb MODULE
    "${DRIVER}/filegdbindex.cpp"
    "${DRIVER}/filegdbindex_write.cpp"
    "${DRIVER}/filegdbtable.cpp"
    "${DRIVER}/filegdbtable_write.cpp"
    "${DRIVER}/filegdbtable_write_fields.cpp"
    "${DRIVER}/filegdbtable_freelist.cpp"
    "${DRIVER}/ogropenfilegdbdatasource.cpp"
    "${DRIVER}/ogropenfilegdbdatasource_write.cpp"
    "${DRIVER}/ogropenfilegdb_generate_uuid.cpp"
    "${DRIVER}/ogropenfilegdbdriver.cpp"
    "${DRIVER}/ogropenfilegdbdrivercore.cpp"
    "${DRIVER}/ogropenfilegdblayer.cpp"
    "${DRIVER}/ogropenfilegdblayer_write.cpp"
    "${DRIVER}/gdalopenfilegdbrasterband.cpp")
target_compile_features(zerogis_openfilegdb PRIVATE cxx_std_17)
target_compile_options(zerogis_openfilegdb PRIVATE /utf-8)
target_compile_definitions(zerogis_openfilegdb PRIVATE GDAL_COMPILATION CPL_DISABLE_DLL NOMINMAX WIN32_LEAN_AND_MEAN)
target_include_directories(zerogis_openfilegdb PRIVATE "${GDAL_SDK}/include" "${CMAKE_CURRENT_BINARY_DIR}"
 "${GDAL_SOURCE}/gcore" "${GDAL_SOURCE}/port" "${GDAL_SOURCE}/ogr" "${GDAL_SOURCE}/ogr/ogrsf_frmts"
 "${GDAL_SOURCE}/frmts/mem")
target_link_libraries(zerogis_openfilegdb PRIVATE "${GDAL_SDK}/lib/gdal313.lib")

set_target_properties(zerogis_openfilegdb PROPERTIES OUTPUT_NAME ogr_zerogis_openfilegdb)

