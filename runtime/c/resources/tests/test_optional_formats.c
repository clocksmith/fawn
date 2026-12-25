/* SPDX-License-Identifier: MIT */
#include "fixture.h"
static const WGPUTextureFormat storage[]={
 WGPUTextureFormat_R8Unorm,WGPUTextureFormat_R8Snorm,WGPUTextureFormat_R8Uint,WGPUTextureFormat_R8Sint,
 WGPUTextureFormat_RG8Unorm,WGPUTextureFormat_RG8Snorm,WGPUTextureFormat_RG8Uint,WGPUTextureFormat_RG8Sint,
 WGPUTextureFormat_R16Unorm,WGPUTextureFormat_R16Snorm,WGPUTextureFormat_R16Uint,WGPUTextureFormat_R16Sint,WGPUTextureFormat_R16Float,
 WGPUTextureFormat_RG16Unorm,WGPUTextureFormat_RG16Snorm,WGPUTextureFormat_RG16Uint,WGPUTextureFormat_RG16Sint,WGPUTextureFormat_RG16Float,
 WGPUTextureFormat_RGBA16Unorm,WGPUTextureFormat_RGBA16Snorm,WGPUTextureFormat_RGB10A2Uint,WGPUTextureFormat_RGB10A2Unorm,WGPUTextureFormat_RG11B10Ufloat};
static const WGPUTextureFormat render[]={WGPUTextureFormat_R8Snorm,WGPUTextureFormat_RG8Snorm,WGPUTextureFormat_RGBA8Snorm,
 WGPUTextureFormat_R16Unorm,WGPUTextureFormat_R16Snorm,WGPUTextureFormat_RG16Unorm,WGPUTextureFormat_RG16Snorm,
 WGPUTextureFormat_RGBA16Unorm,WGPUTextureFormat_RGBA16Snorm};
static void storage_case(WGPUTextureFormat format,uint32_t feature)
{
 fixture f=fresh(); doe_resource_config c=config(&f);
 doe_resource_texture_desc desc=texture_desc(); doe_resource_texture_limits limits=texture_limits();
 desc.format=format; desc.usage=WGPUTextureUsage_StorageBinding;
 assert(doe_resource_texture_validate_with_features(&desc,&limits, 0)==DOE_RESOURCE_USAGE);
 assert(doe_resource_texture_validate_with_features(&desc,&limits,feature)==DOE_RESOURCE_OK);
 doe_resource_layout_entry entry={.visibility=WGPUShaderStage_Compute,.kind=DOE_BIND_STORAGE_TEXTURE,
  .storage_access=WGPUStorageTextureAccess_WriteOnly,.storage_format=format};
 doe_resource_layout *layout=NULL;
 assert(doe_resource_layout_create(&c,&entry,1,false,&layout)==DOE_RESOURCE_LAYOUT && !layout);
 c.format_features=feature;
 assert(doe_resource_layout_create(&c,&entry,1,false,&layout)==DOE_RESOURCE_OK);
 doe_resource_layout_release(layout); empty(&f);
}
static void tier2_access(void)
{
 static const WGPUTextureFormat allowed[]={WGPUTextureFormat_R8Unorm,WGPUTextureFormat_R8Uint,WGPUTextureFormat_R8Sint,WGPUTextureFormat_RGBA8Unorm,WGPUTextureFormat_RGBA8Uint,WGPUTextureFormat_RGBA8Sint,WGPUTextureFormat_R16Uint,WGPUTextureFormat_R16Sint,WGPUTextureFormat_R16Float,WGPUTextureFormat_RGBA16Uint,WGPUTextureFormat_RGBA16Sint,WGPUTextureFormat_RGBA16Float,WGPUTextureFormat_RGBA32Uint,WGPUTextureFormat_RGBA32Sint,WGPUTextureFormat_RGBA32Float};
 static const WGPUTextureFormat denied[]={WGPUTextureFormat_RG32Float,WGPUTextureFormat_RG32Uint,
  WGPUTextureFormat_RG32Sint,WGPUTextureFormat_RGBA8Snorm,WGPUTextureFormat_BGRA8Unorm,
  WGPUTextureFormat_RG16Float,WGPUTextureFormat_R8Snorm};
 fixture f=fresh(); doe_resource_config c=config(&f);
 for(size_t i=0;i<sizeof(allowed)/sizeof(*allowed);++i){
  doe_resource_layout_entry entry={.visibility=WGPUShaderStage_Compute,.kind=DOE_BIND_STORAGE_TEXTURE,
   .storage_access=WGPUStorageTextureAccess_ReadWrite,.storage_format=allowed[i]};
  doe_resource_layout *layout=NULL; c.format_features=DOE_RESOURCE_FORMAT_TIER1;
  assert(doe_resource_layout_create(&c,&entry,1,false,&layout)==DOE_RESOURCE_LAYOUT && !layout);
  c.format_features=DOE_RESOURCE_FORMAT_TIER2;
  assert(doe_resource_layout_create(&c,&entry,1,false,&layout)==DOE_RESOURCE_OK);
  doe_resource_layout_release(layout);
 }
 for(size_t i=0;i<sizeof(denied)/sizeof(*denied);++i){
  doe_resource_layout_entry entry={.visibility=WGPUShaderStage_Compute,.kind=DOE_BIND_STORAGE_TEXTURE,
   .storage_access=WGPUStorageTextureAccess_ReadWrite,.storage_format=denied[i]};
  doe_resource_layout *layout=NULL; c.format_features=DOE_RESOURCE_FORMAT_TIER2|DOE_RESOURCE_FORMAT_BGRA8_STORAGE;
  assert(doe_resource_layout_create(&c,&entry,1,false,&layout)==DOE_RESOURCE_LAYOUT && !layout);
 }
 /* bgra8unorm is write-only: its feature admits no load. */
 doe_resource_layout_entry bgra={.visibility=WGPUShaderStage_Compute,.kind=DOE_BIND_STORAGE_TEXTURE,
  .storage_access=WGPUStorageTextureAccess_ReadOnly,.storage_format=WGPUTextureFormat_BGRA8Unorm};
 doe_resource_layout *layout=NULL; c.format_features=DOE_RESOURCE_FORMAT_BGRA8_STORAGE;
 assert(doe_resource_layout_create(&c,&bgra,1,false,&layout)==DOE_RESOURCE_LAYOUT && !layout);
 empty(&f);
}
static void properties_query(void)
{
 doe_resource_format_properties p={0};
 assert(doe_resource_format_properties_get(WGPUTextureFormat_RGBA8Unorm,0,&p)==DOE_RESOURCE_OK);
 assert(p.block_bytes==4 && p.block_width==1 && p.sampled && p.filterable && p.renderable &&
  p.blendable && p.multisample && p.storage && !p.read_write && !p.depth && !p.stencil);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_R32Float,0,&p)==DOE_RESOURCE_OK);
 assert(!p.filterable && !p.blendable && p.multisample && p.read_write);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_R32Float,
  DOE_RESOURCE_FORMAT_FLOAT32_FILTERABLE|DOE_RESOURCE_FORMAT_FLOAT32_BLENDABLE,&p)==DOE_RESOURCE_OK);
 assert(p.filterable && p.blendable);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_RG11B10Ufloat,0,&p)==DOE_RESOURCE_OK);
 assert(!p.renderable && !p.storage);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_RG11B10Ufloat,DOE_RESOURCE_FORMAT_TIER2,&p)==DOE_RESOURCE_OK);
 assert(p.renderable && p.storage && !p.read_write);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_RGBA8Uint,DOE_RESOURCE_FORMAT_TIER2,&p)==DOE_RESOURCE_OK);
 assert(!p.filterable && !p.blendable && p.read_write);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_Depth32FloatStencil8,0,&p)==DOE_RESOURCE_OK);
 assert(p.depth && p.stencil && p.renderable && p.multisample && !p.storage && !p.blendable);
 assert(doe_resource_format_properties_get(WGPUTextureFormat_BC1RGBAUnorm,0,&p)==DOE_RESOURCE_OK);
 assert(p.block_bytes==8 && p.block_width==4 && p.block_height==4 && !p.renderable && !p.storage);
 doe_resource_format_properties saved=p;
 assert(doe_resource_format_properties_get(WGPUTextureFormat_Undefined,0,&p)==DOE_RESOURCE_UNSUPPORTED);
 assert(!memcmp(&saved,&p,sizeof(p)));
}
/* A texture may be viewed as its srgb twin and as no other format; EAC formats have no twin. */
static void compressed_views(void)
{
 static const struct { WGPUTextureFormat format,view; doe_resource_status status; } cases[]={
  {WGPUTextureFormat_ETC2RGB8Unorm,WGPUTextureFormat_ETC2RGB8UnormSrgb,DOE_RESOURCE_OK},
  {WGPUTextureFormat_ETC2RGBA8UnormSrgb,WGPUTextureFormat_ETC2RGBA8Unorm,DOE_RESOURCE_OK},
  {WGPUTextureFormat_ETC2RGB8UnormSrgb,WGPUTextureFormat_ETC2RGB8A1Unorm,DOE_RESOURCE_LAYOUT},
  {WGPUTextureFormat_EACR11Unorm,WGPUTextureFormat_EACR11Snorm,DOE_RESOURCE_LAYOUT},
  {WGPUTextureFormat_ASTC4x4Unorm,WGPUTextureFormat_ASTC4x4UnormSrgb,DOE_RESOURCE_OK},
  {WGPUTextureFormat_ASTC12x12UnormSrgb,WGPUTextureFormat_ASTC12x12Unorm,DOE_RESOURCE_OK},
  {WGPUTextureFormat_ASTC4x4UnormSrgb,WGPUTextureFormat_ASTC5x4Unorm,DOE_RESOURCE_LAYOUT}};
 for(size_t i=0;i<sizeof(cases)/sizeof(*cases);++i){
  doe_resource_texture_desc desc=texture_desc(); doe_resource_texture_limits limits=texture_limits();
  desc.format=cases[i].format; desc.width=desc.height=60; /* Whole blocks in each of these formats. */
  desc.view_formats=&cases[i].view; desc.view_format_count=1;
  assert(doe_resource_texture_validate_with_features(&desc,&limits, 0)==cases[i].status);
 }
}
int main(void)
{
 doe_resource_texture_desc rg11=texture_desc();
 doe_resource_texture_limits rg11_limits=texture_limits();
 rg11.format=WGPUTextureFormat_RG11B10Ufloat;
 rg11.usage=WGPUTextureUsage_RenderAttachment;
 assert(doe_resource_texture_validate_with_features(&rg11,&rg11_limits, 0)==DOE_RESOURCE_USAGE);
 assert(doe_resource_texture_validate_with_features(&rg11,&rg11_limits,DOE_RESOURCE_FORMAT_RG11_RENDER)==DOE_RESOURCE_OK);
 tier2_access();
 compressed_views();
 properties_query();
 for(size_t i=0;i<sizeof(storage)/sizeof(*storage);++i) storage_case(storage[i],DOE_RESOURCE_FORMAT_TIER1);
 storage_case(WGPUTextureFormat_BGRA8Unorm,DOE_RESOURCE_FORMAT_BGRA8_STORAGE);
 for(size_t i=0;i<sizeof(render)/sizeof(*render);++i){
  doe_resource_texture_desc desc=texture_desc(); doe_resource_texture_limits limits=texture_limits();
  desc.format=render[i]; desc.usage=WGPUTextureUsage_RenderAttachment;
  assert(!doe_resource_format_color_renderable(desc.format,0));
  assert(doe_resource_texture_validate_with_features(&desc,&limits, 0)==DOE_RESOURCE_USAGE);
  assert(doe_resource_texture_validate_with_features(&desc,&limits,DOE_RESOURCE_FORMAT_TIER1)==DOE_RESOURCE_OK);
  const bool signed8=desc.format==WGPUTextureFormat_R8Snorm || desc.format==WGPUTextureFormat_RG8Snorm ||
   desc.format==WGPUTextureFormat_RGBA8Snorm;
  for (unsigned i=0;i<2;++i) {
   uint32_t flags=DOE_RESOURCE_FORMAT_TIER1;
   if (i) flags|=DOE_RESOURCE_FORMAT_FLOAT32_FILTERABLE|DOE_RESOURCE_FORMAT_FLOAT32_BLENDABLE;
   doe_resource_format_properties properties;
   assert(doe_resource_format_properties_get(desc.format,flags,&properties)==DOE_RESOURCE_OK);
   assert(properties.sampled && properties.renderable && properties.blendable && properties.multisample);
   assert(properties.filterable==signed8);
  }
  desc.samples=4;
  assert(doe_resource_texture_validate_with_features(&desc,&limits,DOE_RESOURCE_FORMAT_TIER1)==DOE_RESOURCE_OK);
 }
 puts("PASS requested BGRA storage and23 Tier1 storage/9 render format admission; canonical host owner");
}
