@echo off
setlocal
rem Actual Windows SDK / MSVC developer command prompt; builds, never runs.
rem OUT must be a dedicated build directory, not a source directory.
if "%OUT%"=="" set "OUT=%TEMP%\doe-c-d3d12"
if not exist "%OUT%" mkdir "%OUT%"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /Iinclude /DDOE_DX_REQUIRE_WINDOWS /c ^
    src\windows_shared_waits.c src\windows_shared.c src\progress.c src\windows_progress.c src\surfaces.c src\windows_surface.c src\windows_storage_sizes.c ^
    src\pipeline_cache.c src\texture_initialize.c src\texture_subresources.c src\texture_views.c src\windows_cache.c src\windows_blob_cache.c src\windows_cache_key.c src\windows_texture_initialize.c src\windows_texture_subresources.c src\windows_texture_views.c ^
    src\upload_slices.c src\command_storage.c src\context.c src\resources.c src\commands.c ^
    src\compute.c src\pipeline.c src\textures.c ^
    src\texture_transfer.c src\texture_regions.c src\render_pipeline.c src\render_commands.c src\render_vertices.c src\samplers.c src\bindings.c src\graphics.c ^
    src\timestamps.c src\windows_context.c src\windows_caps.c src\windows_adapter.c src\windows_resources.c ^
    src\windows_commands.c src\windows_pipeline.c src\windows_bindings.c ^
    src\windows_textures.c src\windows_texture_regions.c src\windows_samplers.c src\windows_transitions.c src\windows_states.c src\windows_render_pipeline.c src\windows_render_commands.c src\windows_graphics.c src\windows_timestamps.c ^
    src\vertex_layout.c src\geometry.c src\windows_geometry.c ^
    /Fo"%OUT%\\"
if not "%errorlevel%"=="0" exit /b 1
lib /nologo /OUT:"%OUT%\doe_d3d12.lib" ^
    "%OUT%\windows_shared_waits.obj" "%OUT%\windows_shared.obj" "%OUT%\progress.obj" "%OUT%\windows_progress.obj" "%OUT%\surfaces.obj" "%OUT%\windows_surface.obj" "%OUT%\windows_storage_sizes.obj" ^
    "%OUT%\pipeline_cache.obj" "%OUT%\texture_initialize.obj" "%OUT%\texture_subresources.obj" "%OUT%\texture_views.obj" "%OUT%\windows_cache.obj" "%OUT%\windows_blob_cache.obj" "%OUT%\windows_cache_key.obj" "%OUT%\windows_texture_initialize.obj" "%OUT%\windows_texture_subresources.obj" "%OUT%\windows_texture_views.obj" ^
    "%OUT%\upload_slices.obj" "%OUT%\command_storage.obj" "%OUT%\context.obj" "%OUT%\resources.obj" "%OUT%\commands.obj" ^
    "%OUT%\compute.obj" "%OUT%\pipeline.obj" "%OUT%\textures.obj" ^
    "%OUT%\texture_transfer.obj" "%OUT%\texture_regions.obj" "%OUT%\render_pipeline.obj" "%OUT%\render_commands.obj" "%OUT%\render_vertices.obj" "%OUT%\samplers.obj" "%OUT%\bindings.obj" "%OUT%\graphics.obj" ^
    "%OUT%\timestamps.obj" "%OUT%\windows_context.obj" "%OUT%\windows_caps.obj" "%OUT%\windows_adapter.obj" "%OUT%\windows_resources.obj" ^
    "%OUT%\windows_commands.obj" "%OUT%\windows_pipeline.obj" "%OUT%\windows_bindings.obj" ^
    "%OUT%\windows_textures.obj" "%OUT%\windows_texture_regions.obj" "%OUT%\windows_samplers.obj" "%OUT%\windows_transitions.obj" "%OUT%\windows_states.obj" "%OUT%\windows_render_pipeline.obj" "%OUT%\windows_render_commands.obj" "%OUT%\windows_graphics.obj" "%OUT%\windows_timestamps.obj" ^
    "%OUT%\vertex_layout.obj" "%OUT%\geometry.obj" "%OUT%\windows_geometry.obj"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /D_CRT_SECURE_NO_WARNINGS /Iinclude ^
    tests\native_compute.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\native_compute.obj" /Fe"%OUT%\native_compute.exe"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /D_CRT_SECURE_NO_WARNINGS /Iinclude ^
    tests\native_texture.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\native_texture.obj" /Fe"%OUT%\native_texture.exe"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /D_CRT_SECURE_NO_WARNINGS /Iinclude ^
    tests\native_graphics.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\native_graphics.obj" /Fe"%OUT%\native_graphics.exe"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /D_CRT_SECURE_NO_WARNINGS /Iinclude ^
    tests\native_mesh.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\native_mesh.obj" /Fe"%OUT%\native_mesh.exe"
if not "%errorlevel%"=="0" exit /b 1
rem SDK-typed CPU call controls; root workflow runs this explicitly, never a GPU.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_caps.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_caps.obj" /Fe"%OUT%\test_windows_caps.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Actual SDK CPU region call control; never a device.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_texture_regions.c src\windows_texture_regions.c ^
    /Fo"%OUT%\\" /Fe"%OUT%\test_windows_texture_regions.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Official SDK CPU descriptor/root serialization only; never a device.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_sampled.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_sampled.obj" /Fe"%OUT%\test_windows_sampled.exe"
if not "%errorlevel%"=="0" exit /b 1
rem New whole-pass/stage roots and packed descriptor CPU control; no device.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_render.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_render.obj" /Fe"%OUT%\test_windows_render.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Tracked buffer states and recorded-binding skips; fake list, no device.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_states.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_states.obj" /Fe"%OUT%\test_windows_states.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Canonical PSO key values using real SDK declarations, build only.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_cache.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_cache.obj" /Fe"%OUT%\test_windows_cache.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Official SDK fence/event call composition, injected outcomes, no device.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_wait.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_wait.obj" /Fe"%OUT%\test_windows_wait.exe"
if not "%errorlevel%"=="0" exit /b 1
rem Typed event-lease failure/lifetime controls, no adapter or GPU.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_progress.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_progress.obj" /Fe"%OUT%\test_windows_progress.exe"
if not "%errorlevel%"=="0" exit /b 1

rem Build only; explicit --warp execution is a separate software fixture.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\native_shared.c "%OUT%\doe_d3d12.lib" d3d11.lib d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\native_shared.obj" /Fe"%OUT%\native_shared.exe"
if not "%errorlevel%"=="0" exit /b 1
rem SDK-only composition of imported wait leases and partial Queue.Wait failure.
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_shared_waits.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_shared_waits.obj" /Fe"%OUT%\test_windows_shared_waits.exe"
if not "%errorlevel%"=="0" exit /b 1
cl /nologo /std:c11 /W4 /WX /Iinclude ^
    tests\test_windows_readback_zero.c "%OUT%\doe_d3d12.lib" d3d12.lib dxgi.lib dxguid.lib user32.lib ^
    /Fo"%OUT%\test_windows_readback_zero.obj" /Fe"%OUT%\test_windows_readback_zero.exe"
if not "%errorlevel%"=="0" exit /b 1
exit /b 0
