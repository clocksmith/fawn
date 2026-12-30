{
  "targets": [
    {
      "target_name": "doe_napi",
      "sources": [
        "../../runtime/bridge/webgpu-addon/doe_napi_globals.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_library.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_env.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_handles.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_helpers.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_instance.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_buffer.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_shader.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_pipeline.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_pipeline_async.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_commands.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_queue.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_queue_write.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_queue_bundle.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_queue_poll.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_queue_texture.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_formats.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_render.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_render_pipeline.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_bind_groups.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_encoder_debug.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_caps.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_device_events.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_program.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_infra.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_stubs.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_immediates.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_device.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_encoder.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_nd_creators.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_surface.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_waker.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_write_range.c",
        "../../runtime/bridge/webgpu-addon/doe_napi_init.c"
      ],
      "include_dirs": [],
      "defines": ["NAPI_VERSION=8"],
      "conditions": [
        [
          "OS=='mac'",
          {
            "xcode_settings": {
              "OTHER_CFLAGS": ["-std=c11"],
              "MACOSX_DEPLOYMENT_TARGET": "13.0"
            }
          }
        ],
        [
          "OS=='linux'",
          {
            "cflags": ["-std=c11"]
          }
        ]
      ]
    }
  ]
}
