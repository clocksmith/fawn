// Typed Node-API transport for the same Vulkan ABI used by Bun. JavaScript
// sees opaque registry IDs, copied typed arrays and bounded mapping operations.
#include <node_api.h>
#include "vulkan-abi.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <unordered_map>
#include <vector>

namespace {
using Id = uint64_t;
constexpr uint64_t MaxBuffer = 64 * 1024 * 1024;
enum Kind { Instance, Gpu, Device, Queue, Buffer, Memory, Mapping, Pool, Command, Fence,
            Shader, SetLayout, Layout, Pipeline, DescriptorPool, Set };
struct Entry {
    Kind kind;
    uintptr_t value;
    Id parent;
    uint64_t size = 0;
    Id linked = 0;
    int phase = 0;
    std::vector<Id> refs;
    std::vector<uint32_t> bindings;
    std::unordered_map<uint32_t,Id> resources;
    std::vector<Id> bound;
};
struct Context {
    std::unordered_map<Id, Entry> objects;
    Id device = 0;
    bool closed = false;
};
std::atomic<Id> next_id{1};
void require(bool condition, const char *message) {
    if (!condition) throw std::invalid_argument(message);
}

struct Call {
    napi_env env;
    Context &context;
    napi_value *args;
    napi_value number(int64_t n) { napi_value v; napi_create_int64(env, n, &v); return v; }
    bool null(size_t i) {
        napi_valuetype t;
        return napi_typeof(env, args[i], &t) == napi_ok && t == napi_null;
    }
    uint32_t word(size_t i) {
        double n;
        require(napi_get_value_double(env, args[i], &n) == napi_ok && std::isfinite(n) &&
                n >= 0 && n <= UINT32_MAX && std::floor(n) == n, "expected uint32");
        return static_cast<uint32_t>(n);
    }
    uint64_t big(size_t i) {
        uint64_t out; bool exact;
        require(napi_get_value_bigint_uint64(env, args[i], &out, &exact) == napi_ok && exact,
                "expected unsigned 64-bit value");
        return out;
    }
    template<class T> T *array(size_t i, napi_typedarray_type wanted, size_t min, size_t *length = nullptr) {
        napi_typedarray_type type;
        size_t count, offset; void *data; napi_value backing;
        require(napi_get_typedarray_info(env, args[i], &type, &count, &data, &backing, &offset) == napi_ok &&
                type == wanted && count >= min && (data || count == 0), "typed array has wrong type or length");
        bool ordinary = false;
        require(napi_is_arraybuffer(env,backing,&ordinary)==napi_ok && ordinary,
                "shared backing stores are not accepted by the Vulkan transport");
        if (length) *length = count;
        return static_cast<T *>(data);
    }
    uint32_t *words(size_t i, size_t min) { return array<uint32_t>(i, napi_uint32_array, min); }
    uint64_t *ids(size_t i, size_t min) { return array<uint64_t>(i, napi_biguint64_array, min); }
    uint8_t *bytes(size_t i, size_t min, size_t *length = nullptr) { return array<uint8_t>(i, napi_uint8_array, min, length); }
    Entry &get(Id id, Kind kind) {
        auto it = context.objects.find(id);
        require(it != context.objects.end() && it->second.kind == kind, "invalid or released Vulkan handle");
        return it->second;
    }
    template<class T> T native(Id id, Kind kind) { return reinterpret_cast<T>(get(id, kind).value); }
    template<class T> Id save(T value, Kind kind, Id parent, uint64_t size = 0) {
        require(value != nullptr, "Vulkan returned a null handle");
        Id id = next_id.fetch_add(1);
        context.objects.emplace(id, Entry{kind, reinterpret_cast<uintptr_t>(value), parent, size, 0, 0, {}, {}, {}, {}});
        return id;
    }
    template<class T, class F> napi_value make(size_t out, Kind kind, Id parent, F create, uint64_t size = 0) {
        uint64_t *slot = ids(out, 1);
        T h{}; VkResult r = create(&h);
        *slot = r == VK_SUCCESS ? save(h, kind, parent, size) : 0;
        return number(r);
    }
    bool referenced(Id id) const {
        for (const auto &[key, r] : context.objects) {
            if (key != id && (r.parent == id || r.linked == id ||
                std::find(r.refs.begin(), r.refs.end(), id) != r.refs.end())) return true;
        }
        return false;
    }
    void idle(Id id) { require(!referenced(id), "Vulkan resource remains in use"); }
    template<class T> std::vector<T> handles(size_t i, uint32_t count, Kind kind) {
        if (!count) return {};
        uint64_t *input = ids(i, count); std::vector<T> result;
        for (uint32_t n = 0; n < count; ++n) result.push_back(native<T>(input[n], kind));
        return result;
    }
};

#define NATIVE(TYPE,INDEX,KIND) c.native<TYPE>(c.big(INDEX), KIND)
#define MAKE(TYPE,OUT,KIND,PARENT,EXPR) c.make<TYPE>(OUT,KIND,PARENT,[&](TYPE *out){return (EXPR);})
#define DEVICE NATIVE(VkDevice,0,Device)
#define CMD NATIVE(VkCommandBuffer,0,Command)
#define GPU NATIVE(VkPhysicalDevice,0,Gpu)

enum Op { instance, destroy_instance, physical_devices, properties, queue_families,
    queue_family_stride, queue_family_flags, memory_types, device, destroy_device, queue,
    buffer, destroy_buffer, requirements, allocate, free_memory, bind, map, unmap,
    pool, destroy_pool, command, free_command, begin, copy, barrier, end, fence,
    destroy_fence, submit, status, shader, destroy_shader, set_layout, destroy_set_layout,
    pipeline_layout, destroy_pipeline_layout, compute_pipeline, destroy_pipeline,
    descriptor_pool, destroy_descriptor_pool, sets, storage, bind_pipeline,
    bind_sets, dispatch, zero_mapping, read_mapping, write_mapping, close_transport };

napi_value call(Call &c, Op op) {
    auto &objects = c.context.objects;
    auto done = [&](){ return c.number(0); };
    switch (op) {
    case instance:
        require(objects.empty(), "instance already exists");
        return MAKE(VkInstance,0,Instance,0,doe_vk_instance(out));
    case physical_devices: {
        auto inst = NATIVE(VkInstance,0,Instance); uint32_t *n = c.words(1,1);
        if (c.null(2)) return c.number(doe_vk_physical_devices(inst,n,nullptr));
        require(*n > 0 && *n <= 1024, "invalid physical device count");
        uint64_t *ids = c.ids(2,*n); std::vector<VkPhysicalDevice> values(*n);
        auto r = doe_vk_physical_devices(inst,n,values.data());
        if (r == VK_SUCCESS) for (uint32_t i=0; i<*n; ++i) ids[i]=c.save(values[i],Gpu,c.big(0));
        return c.number(r);
    }
    case properties: {
        auto gpu=GPU; auto *values=c.words(1,15); char name[VK_MAX_PHYSICAL_DEVICE_NAME_SIZE]{};
        auto *output=c.bytes(2,sizeof(name)); doe_vk_properties(gpu,values,name); memcpy(output,name,sizeof(name)); return done();
    }
    case queue_families: {
        auto gpu=GPU; auto *count=c.words(1,1);
        if (c.null(2)) { doe_vk_queue_families(gpu,count,nullptr); return done(); }
        require(*count > 0 && *count <= 1024, "invalid queue family count");
        auto *bytes=c.bytes(2,*count*sizeof(VkQueueFamilyProperties));
        std::vector<VkQueueFamilyProperties> families(*count);
        doe_vk_queue_families(gpu,count,families.data());
        memcpy(bytes,families.data(),*count*sizeof(VkQueueFamilyProperties)); return done();
    }
    case queue_family_stride: return c.number(doe_vk_queue_family_stride());
    case queue_family_flags: {
        size_t count; auto *bytes=c.bytes(0,0,&count); uint32_t index=c.word(1);
        require(index < count/sizeof(VkQueueFamilyProperties), "invalid queue family index");
        VkQueueFamilyProperties property;
        memcpy(&property,bytes+index*sizeof(property),sizeof(property));
        return c.number(doe_vk_queue_family_flags(&property,0));
    }
    case memory_types: { auto gpu=GPU; return c.number(doe_vk_memory_types(gpu,c.words(1,VK_MAX_MEMORY_TYPES))); }
    case device: {
        require(!c.context.device,"device already exists");
        auto gpu=GPU; uint32_t family=c.word(1), n=0;
        doe_vk_queue_families(gpu,&n,nullptr); require(family<n,"invalid queue family");
        std::vector<VkQueueFamilyProperties> families(n); doe_vk_queue_families(gpu,&n,families.data());
        require(families[family].queueCount && (families[family].queueFlags & VK_QUEUE_COMPUTE_BIT),"requires a compute queue");
        auto v=MAKE(VkDevice,2,Device,c.big(0),doe_vk_device(gpu,family,out));
        if (Id d=*c.ids(2,1)) {c.context.device=d; c.get(d,Device).size=family;}
        return v;
    }
    case queue: {
        auto d=DEVICE; uint32_t family=c.word(1); require(family==c.get(c.big(0),Device).size,"wrong queue family");
        uint64_t *id=c.ids(2,1); VkQueue q; doe_vk_queue(d,family,&q); *id=c.save(q,Queue,c.big(0)); return done();
    }
    case buffer: {
        auto d=DEVICE; auto size=c.big(1); auto usage=c.word(2);
        require(size>0 && size<=MaxBuffer && usage==(1|2|0x20),"invalid transfer/storage buffer descriptor");
        return c.make<VkBuffer>(3,Buffer,c.big(0),[&](VkBuffer *out){return doe_vk_buffer(d,size,usage,out);},size);
    }
    case requirements: {
        auto d=DEVICE; auto b=NATIVE(VkBuffer,1,Buffer); auto *size=c.ids(2,1); auto *bits=c.words(3,1);
        doe_vk_requirements(d,b,size,bits); return done();
    }
    case allocate: {
        auto d=DEVICE; auto size=c.big(1); auto type=c.word(2);
        require(size>0 && size<=MaxBuffer+(1<<20),"invalid Vulkan allocation size");
        auto gpu=c.native<VkPhysicalDevice>(c.get(c.big(0),Device).parent,Gpu);
        uint32_t flags[VK_MAX_MEMORY_TYPES]; uint32_t count=doe_vk_memory_types(gpu,flags);
        require(type<count && (flags[type]&6)==6,"requires host-visible coherent memory");
        auto v=c.make<VkDeviceMemory>(3,Memory,c.big(0),[&](VkDeviceMemory *out){return doe_vk_allocate(d,size,type,out);},size);
        if (Id id=*c.ids(3,1)) c.get(id,Memory).phase=static_cast<int>(type);
        return v;
    }
    case bind: {
        auto d=DEVICE; Id b=c.big(1),m=c.big(2); auto buffer=c.native<VkBuffer>(b,Buffer);
        auto memory=c.native<VkDeviceMemory>(m,Memory); auto &br=c.get(b,Buffer); auto &mr=c.get(m,Memory);
        VkDeviceSize size; uint32_t bits; doe_vk_requirements(d,buffer,&size,&bits);
        require(!br.linked && !c.referenced(m) && mr.size>=size && (bits&(1u<<mr.phase)),"invalid buffer memory binding");
        auto r=doe_vk_bind(d,buffer,memory); if(r==VK_SUCCESS) br.linked=m; return c.number(r);
    }
    case map: {
        auto d=DEVICE; Id m=c.big(1); auto memory=c.native<VkDeviceMemory>(m,Memory); auto &mr=c.get(m,Memory);
        auto size=c.big(2); require(!mr.linked && size>0 && size<=mr.size,"invalid mapped size or already mapped");
        auto v=c.make<void *>(3,Mapping,m,[&](void **out){return doe_vk_map(d,memory,size,out);},size);
        if (Id token=*c.ids(3,1)) c.get(m,Memory).linked=token;
        return v;
    }
    case unmap: {
        auto d=DEVICE; Id m=c.big(1); auto memory=c.native<VkDeviceMemory>(m,Memory); auto &mr=c.get(m,Memory);
        require(mr.linked!=0,"memory is not mapped");
        doe_vk_unmap(d,memory); objects.erase(mr.linked); mr.linked=0; return done();
    }
    case zero_mapping: case read_mapping: case write_mapping: {
        auto &mapping=c.get(c.big(0),Mapping);
        const uint32_t offset=op==zero_mapping ? 0 : c.word(1);
        size_t length; uint8_t *source=nullptr;
        if(op==write_mapping) source=c.bytes(2,0,&length);
        else length=c.word(op==zero_mapping?1:2);
        require(offset<=mapping.size && length<=mapping.size-offset,"mapped range exceeds allocation");
        auto *dest=reinterpret_cast<uint8_t *>(mapping.value)+offset;
        if(op==read_mapping) {
            napi_value ab, view; void *data;
            require(napi_create_arraybuffer(c.env,length,&data,&ab)==napi_ok,"cannot allocate readback");
            if(length) memcpy(data,dest,length);
            require(napi_create_typedarray(c.env,napi_uint8_array,length,ab,0,&view)==napi_ok,"cannot create readback view");
            return view;
        }
        if(length) { if(op==write_mapping) memcpy(dest,source,length); else memset(dest,0,length); }
        return done();
    }
    case pool: {
        auto d=DEVICE; auto family=c.word(1); require(family==c.get(c.big(0),Device).size,"invalid pool family");
        return MAKE(VkCommandPool,2,Pool,c.big(0),doe_vk_pool(d,family,out));
    }
    case command: {
        auto d=DEVICE; auto p=NATIVE(VkCommandPool,1,Pool);
        return MAKE(VkCommandBuffer,2,Command,c.big(1),doe_vk_command(d,p,out));
    }
    case begin: {
        auto cmd=CMD; auto &record=c.get(c.big(0),Command); require(record.phase==0,"command is already used");
        auto r=doe_vk_begin(cmd); if(r==VK_SUCCESS) record.phase=1; return c.number(r);
    }
    case copy: {
        auto cmd=CMD; auto &record=c.get(c.big(0),Command); require(record.phase==1,"command is not recording");
        Id src=c.big(1),dst=c.big(2); auto &s=c.get(src,Buffer); auto &d=c.get(dst,Buffer);
        uint64_t so=c.big(3),doff=c.big(4),size=c.big(5);
        require(s.linked && d.linked && src!=dst && size && !(so%4||doff%4||size%4) &&
                so<=s.size && size<=s.size-so && doff<=d.size && size<=d.size-doff,"invalid Vulkan copy range");
        record.refs.push_back(src); record.refs.push_back(dst);
        doe_vk_copy(cmd,c.native<VkBuffer>(src,Buffer),c.native<VkBuffer>(dst,Buffer),so,doff,size); return done();
    }
    case barrier: {
        auto cmd=CMD; require(c.get(c.big(0),Command).phase==1,"command is not recording");
        doe_vk_barrier(cmd,c.word(1),c.word(2),c.word(3),c.word(4)); return done();
    }
    case end: {
        auto cmd=CMD; auto &r=c.get(c.big(0),Command); require(r.phase==1,"command is not recording");
        auto status=doe_vk_end(cmd); if(status==VK_SUCCESS) r.phase=2; return c.number(status);
    }
    case fence: { auto d=DEVICE; return MAKE(VkFence,1,Fence,c.big(0),doe_vk_fence(d,out)); }
    case submit: {
        auto q=NATIVE(VkQueue,0,Queue); Id cmd=c.big(1), f=c.big(2); auto &cr=c.get(cmd,Command); auto &fr=c.get(f,Fence);
        require(cr.phase==2 && fr.phase==0,"command or fence is unavailable");
        auto r=doe_vk_submit(q,c.native<VkCommandBuffer>(cmd,Command),c.native<VkFence>(f,Fence));
        if(r==VK_SUCCESS) {cr.phase=3; fr.linked=cmd;fr.phase=1;} return c.number(r);
    }
    case status: {
        auto d=DEVICE; auto f=NATIVE(VkFence,1,Fence); auto &fr=c.get(c.big(1),Fence);
        auto r=doe_vk_status(d,f);
        if(fr.linked && (r==VK_SUCCESS || r==VK_ERROR_DEVICE_LOST)) {
            c.get(fr.linked,Command).phase=4; fr.linked=0; fr.phase=2;
        }
        return c.number(r);
    }
    case shader: {
        auto d=DEVICE; auto length=c.big(2);
        require(length>=20 && length<=4*1024*1024 && !(length%4),"invalid SPIR-V length");
        auto *code=c.words(1,length/4); require(code[0]==0x07230203,"invalid SPIR-V header");
        return MAKE(VkShaderModule,3,Shader,c.big(0),doe_vk_shader(d,code,length,out));
    }
    case set_layout: {
        auto d=DEVICE; auto count=c.word(2); require(count<=8,"too many descriptor bindings");
        auto *indices=count ? c.words(1,count) : nullptr;
        for(uint32_t i=0;i<count;i++) for(uint32_t j=0;j<i;j++) require(indices[i]!=indices[j],"duplicate binding");
        auto v=MAKE(VkDescriptorSetLayout,3,SetLayout,c.big(0),doe_vk_set_layout(d,indices,count,out));
        if (Id id=*c.ids(3,1); id && count) c.get(id,SetLayout).bindings.assign(indices,indices+count);
        return v;
    }
    case pipeline_layout: {
        auto d=DEVICE; auto n=c.word(2); require(n<=4,"too many descriptor sets");
        auto layouts=c.handles<VkDescriptorSetLayout>(1,n,SetLayout);
        auto v=MAKE(VkPipelineLayout,3,Layout,c.big(0),doe_vk_pipeline_layout(d,layouts.data(),n,out));
        if(Id id=*c.ids(3,1); id && n) {auto *ids=c.ids(1,n);c.get(id,Layout).refs.assign(ids,ids+n);}
        return v;
    }
    case compute_pipeline: {
        auto d=DEVICE; auto shader=NATIVE(VkShaderModule,1,Shader); auto layout=NATIVE(VkPipelineLayout,3,Layout);
        size_t n; auto *name=c.bytes(2,1,&n);
        require(n<=128 && name[n-1]==0,"invalid shader entry point");
        auto v=MAKE(VkPipeline,4,Pipeline,c.big(0),doe_vk_compute_pipeline(d,shader,reinterpret_cast<char *>(name),layout,out));
        if(Id id=*c.ids(4,1)) c.get(id,Pipeline).linked=c.big(3);
        return v;
    }
    case descriptor_pool: {
        auto d=DEVICE; auto sets=c.word(1),buffers=c.word(2);
        require(sets>0 && sets<=4 && buffers>0 && buffers<=8,"invalid descriptor pool size");
        return MAKE(VkDescriptorPool,3,DescriptorPool,c.big(0),doe_vk_descriptor_pool(d,sets,buffers,out));
    }
    case sets: {
        auto d=DEVICE; Id pool=c.big(1); auto p=c.native<VkDescriptorPool>(pool,DescriptorPool); auto count=c.word(3);
        require(count>0 && count<=4,"invalid descriptor set count");
        auto layouts=c.handles<VkDescriptorSetLayout>(2,count,SetLayout); auto *ids=c.ids(4,count);
        auto *layout_ids=c.ids(2,count);
        std::vector<VkDescriptorSet> result(count);
        auto r=doe_vk_sets(d,p,layouts.data(),count,result.data());
        if(r==VK_SUCCESS) for(uint32_t i=0;i<count;i++) {
            ids[i]=c.save(result[i],Set,pool); c.get(ids[i],Set).linked=layout_ids[i];
        }
        return c.number(r);
    }
    case storage: {
        auto d=DEVICE; Id set=c.big(1),b=c.big(3); auto &sr=c.get(set,Set); auto &br=c.get(b,Buffer);
        auto binding=c.word(2); uint64_t size=c.big(4);
        auto &bindings=c.get(sr.linked,SetLayout).bindings;
        require(!c.referenced(set) && std::find(bindings.begin(),bindings.end(),binding)!=bindings.end() &&
                br.linked && size>0 && size<=br.size,"invalid or in-use descriptor binding");
        sr.resources[binding]=b; sr.refs.push_back(b);
        doe_vk_storage(d,c.native<VkDescriptorSet>(set,Set),binding,c.native<VkBuffer>(b,Buffer),size); return done();
    }
    case bind_pipeline: {
        auto cmd=CMD; auto &cr=c.get(c.big(0),Command); Id pipeline=c.big(1);
        require(cr.phase==1,"command is not recording"); auto p=c.native<VkPipeline>(pipeline,Pipeline);
        cr.linked=pipeline; cr.refs.push_back(pipeline); cr.bound.clear(); doe_vk_bind_pipeline(cmd,p); return done();
    }
    case bind_sets: {
        auto cmd=CMD; auto &cr=c.get(c.big(0),Command); Id layout=c.big(1); auto count=c.word(3);
        require(cr.phase==1 && cr.linked && c.get(cr.linked,Pipeline).linked==layout,"incompatible compute layout");
        auto &lr=c.get(layout,Layout); require(count==lr.refs.size() && count<=4,"incompatible set count");
        auto sets=c.handles<VkDescriptorSet>(2,count,Set); auto *ids=c.ids(2,count);
        for(uint32_t i=0;i<count;i++) {
            auto &sr=c.get(ids[i],Set);
            require(sr.linked==lr.refs[i] && sr.resources.size()==c.get(sr.linked,SetLayout).bindings.size(),
                    "uninitialized or incompatible descriptor set");
            cr.refs.push_back(ids[i]);
        }
        cr.bound.assign(ids,ids+count);
        doe_vk_bind_sets(cmd,c.native<VkPipelineLayout>(layout,Layout),sets.data(),count); return done();
    }
    case dispatch: {
        auto cmd=CMD; auto &cr=c.get(c.big(0),Command);
        require(cr.phase==1 && cr.linked,"expected a recording compute command");
        auto &lr=c.get(c.get(cr.linked,Pipeline).linked,Layout);
        require(cr.bound.size()==lr.refs.size(),"compute descriptor sets not bound");
        auto x=c.word(1),y=c.word(2),z=c.word(3);require(x<=65535 && y<=65535 && z<=65535,"workgroup count exceeds limit");
        doe_vk_dispatch(cmd,x,y,z); return done();
    }
    case destroy_buffer: case free_memory: case destroy_pool: case destroy_fence:
    case destroy_shader: case destroy_set_layout: case destroy_pipeline_layout: case destroy_pipeline: {
        auto d=DEVICE; Id id=c.big(1); c.idle(id);
        switch(op) {
        case destroy_buffer: doe_vk_destroy_buffer(d,c.native<VkBuffer>(id,Buffer)); break;
        case free_memory: require(!c.get(id,Memory).linked,"memory is mapped"); doe_vk_free(d,c.native<VkDeviceMemory>(id,Memory)); break;
        case destroy_pool: doe_vk_destroy_pool(d,c.native<VkCommandPool>(id,Pool)); break;
        case destroy_fence: require(!c.get(id,Fence).linked,"fence in flight");doe_vk_destroy_fence(d,c.native<VkFence>(id,Fence)); break;
        case destroy_shader: doe_vk_destroy_shader(d,c.native<VkShaderModule>(id,Shader)); break;
        case destroy_set_layout: doe_vk_destroy_set_layout(d,c.native<VkDescriptorSetLayout>(id,SetLayout)); break;
        case destroy_pipeline_layout: doe_vk_destroy_pipeline_layout(d,c.native<VkPipelineLayout>(id,Layout)); break;
        case destroy_pipeline: doe_vk_destroy_pipeline(d,c.native<VkPipeline>(id,Pipeline)); break;
        default: break;
        }
        objects.erase(id); return done();
    }
    case free_command: {
        auto d=DEVICE; auto pool=NATIVE(VkCommandPool,1,Pool); Id cmd=c.big(2); auto &cr=c.get(cmd,Command);
        require(cr.parent==c.big(1) && cr.phase!=3,"command in flight or wrong pool"); c.idle(cmd);
        doe_vk_free_command(d,pool,c.native<VkCommandBuffer>(cmd,Command)); objects.erase(cmd); return done();
    }
    case destroy_descriptor_pool: {
        auto d=DEVICE; Id id=c.big(1); auto p=c.native<VkDescriptorPool>(id,DescriptorPool);
        std::vector<Id> children;
        for(const auto &[key,r]:objects) if(r.parent==id) { c.idle(key); children.push_back(key); }
        doe_vk_destroy_descriptor_pool(d,p);
        for(auto key:children) objects.erase(key);
        objects.erase(id); return done();
    }
    case destroy_device: {
        Id id=c.big(0); auto d=DEVICE;
        for(const auto &[key,r]:objects) if(r.parent==id) require(r.kind==Queue,"device owns live resources");
        doe_vk_destroy_device(d);
        for(auto it=objects.begin();it!=objects.end();) {
            if(it->second.parent==id || it->first==id) it=objects.erase(it); else ++it;
        }
        c.context.device=0; return done();
    }
    case destroy_instance: {
        auto i=NATIVE(VkInstance,0,Instance);
        require(!c.context.device,"instance owns a device");
        doe_vk_destroy_instance(i); objects.clear(); return done();
    }
    case close_transport: {
        require(objects.empty(),"transport still owns native objects");
        c.context.closed=true; return done();
    }
    }
    throw std::logic_error("unknown Vulkan operation");
}

struct Method { const char *name; Op op; size_t argc; };
#define METHOD(name,n) {#name,name,n}
const Method methods[] = {
    METHOD(instance,1), METHOD(destroy_instance,1), METHOD(physical_devices,3), METHOD(properties,3),
    METHOD(queue_families,3), METHOD(queue_family_stride,0), METHOD(queue_family_flags,2), METHOD(memory_types,2),
    METHOD(device,3), METHOD(destroy_device,1), METHOD(queue,3), METHOD(buffer,4), METHOD(destroy_buffer,2),
    METHOD(requirements,4), METHOD(allocate,4), {"free",free_memory,2}, METHOD(bind,3), METHOD(map,4), METHOD(unmap,2),
    METHOD(pool,3), METHOD(destroy_pool,2), METHOD(command,3), METHOD(free_command,3), METHOD(begin,1), METHOD(copy,6),
    METHOD(barrier,5), METHOD(end,1), METHOD(fence,2), METHOD(destroy_fence,2), METHOD(submit,3), METHOD(status,2),
    METHOD(shader,4), METHOD(destroy_shader,2), METHOD(set_layout,4), METHOD(destroy_set_layout,2),
    METHOD(pipeline_layout,4), METHOD(destroy_pipeline_layout,2), METHOD(compute_pipeline,5), METHOD(destroy_pipeline,2),
    METHOD(descriptor_pool,4), METHOD(destroy_descriptor_pool,2), METHOD(sets,5), METHOD(storage,5),
    METHOD(bind_pipeline,2), METHOD(bind_sets,4), METHOD(dispatch,4), METHOD(zero_mapping,2),
    METHOD(read_mapping,3), METHOD(write_mapping,3), METHOD(close_transport,0)
};

napi_type_tag transport_tag{0x4caf878892d74a00,0xb5bf663dea11ab04};
napi_value invoke(napi_env env,napi_callback_info info) {
    try {
        napi_value args[7],receiver; void *data; size_t argc=7;
        require(napi_get_cb_info(env,info,&argc,args,&receiver,&data)==napi_ok,"invalid call");
        bool tagged=false;
        require(napi_check_object_type_tag(env,receiver,&transport_tag,&tagged)==napi_ok && tagged,"invalid transport receiver");
        Context *ctx=nullptr;
        require(napi_unwrap(env,receiver,reinterpret_cast<void **>(&ctx))==napi_ok && ctx && !ctx->closed,"closed Vulkan transport");
        const Method &method=*static_cast<const Method *>(data);
        require(argc==method.argc,"wrong number of arguments");
        Call call_args{env,*ctx,args};
        return call(call_args,method.op);
    } catch(const std::exception &e) { napi_throw_error(env,nullptr,e.what()); return nullptr; }
}
void finalize(napi_env,void *data,void *) {
    // Normal device.destroy() drains all fences and releases the registered
    // objects through the shared driver. On abandoned hosts wait for the
    // native device before tearing down children during environment cleanup.
    auto *ctx=static_cast<Context *>(data);
    if (ctx->device) {
        auto device=reinterpret_cast<VkDevice>(ctx->objects.at(ctx->device).value);
        vkDeviceWaitIdle(device);
        // A Vulkan device requires all destroyable children to be released.
        const Kind order[]={DescriptorPool,Pool,Fence,Pipeline,Layout,SetLayout,Shader,Buffer,Mapping,Memory};
        for (Kind k:order) for (auto &[id,r]:ctx->objects) if(r.kind==k) {
            switch(k) {
            case DescriptorPool:doe_vk_destroy_descriptor_pool(device,reinterpret_cast<VkDescriptorPool>(r.value));break;
            case Pool:doe_vk_destroy_pool(device,reinterpret_cast<VkCommandPool>(r.value));break;
            case Fence:doe_vk_destroy_fence(device,reinterpret_cast<VkFence>(r.value));break;
            case Pipeline:doe_vk_destroy_pipeline(device,reinterpret_cast<VkPipeline>(r.value));break;
            case Layout:doe_vk_destroy_pipeline_layout(device,reinterpret_cast<VkPipelineLayout>(r.value));break;
            case SetLayout:doe_vk_destroy_set_layout(device,reinterpret_cast<VkDescriptorSetLayout>(r.value));break;
            case Shader:doe_vk_destroy_shader(device,reinterpret_cast<VkShaderModule>(r.value));break;
            case Buffer:doe_vk_destroy_buffer(device,reinterpret_cast<VkBuffer>(r.value));break;
            case Mapping:doe_vk_unmap(device,reinterpret_cast<VkDeviceMemory>(ctx->objects.at(r.parent).value));break;
            case Memory:doe_vk_free(device,reinterpret_cast<VkDeviceMemory>(r.value));break;
            default:break;
            }
        }
        doe_vk_destroy_device(device);
    }
    for(const auto &[id,r]:ctx->objects) if(r.kind==Instance) doe_vk_destroy_instance(reinterpret_cast<VkInstance>(r.value));
    delete ctx;
}
napi_value open(napi_env env,napi_callback_info) {
    napi_value host; napi_create_object(env,&host);
    auto *ctx=new Context;
    napi_wrap(env,host,ctx,finalize,nullptr,nullptr); napi_type_tag_object(env,host,&transport_tag);
    for(const auto &method:methods) {
        napi_value fn;
        napi_create_function(env,method.name,NAPI_AUTO_LENGTH,invoke,const_cast<Method *>(&method),&fn);
        napi_set_named_property(env,host,method.name,fn);
    }
    return host;
}
} // namespace
NAPI_MODULE_INIT() {
    napi_value factory; napi_create_function(env,"openTransport",NAPI_AUTO_LENGTH,open,nullptr,&factory);
    napi_set_named_property(env,exports,"openTransport",factory); return exports;
}
