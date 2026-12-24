/* SPDX-License-Identifier: MIT
 * Exact typed call controls, not an SDK or physical Metal test. */
#include "../src/objc_abi.h"
#include <assert.h>
#include <stdio.h>
#if defined(__BLOCKS__)
#include <Block.h>
#include <pthread.h>
#include <time.h>
#endif

typedef struct wait_fixture {
    doe_mtl_objc runtime;
    int command, event, status_selector, wait_selector, responds_selector;
    _Atomic size_t status;
    size_t after_wait;
    unsigned waits;
    uint64_t value, milliseconds;
    bool supported, signaled;
} wait_fixture;

static size_t command_status(void *receiver, void *selector)
{
    wait_fixture *fixture = (wait_fixture *)((char *)receiver - offsetof(wait_fixture,command));
    assert(receiver == &fixture->command && selector == &fixture->status_selector);
    return fixture->status;
}

static doe_objc_bool responds(void *receiver, void *selector, void *method)
{
    wait_fixture *fixture = (wait_fixture *)((char *)receiver - offsetof(wait_fixture,event));
    assert(receiver == &fixture->event && selector == &fixture->responds_selector);
    assert(method == &fixture->wait_selector);
    return (doe_objc_bool)fixture->supported;
}

static doe_objc_bool wait_event(void *receiver, void *selector, uint64_t value, uint64_t milliseconds)
{
    wait_fixture *fixture = (wait_fixture *)((char *)receiver - offsetof(wait_fixture,event));
    assert(receiver == &fixture->event && selector == &fixture->wait_selector);
    ++fixture->waits;
    fixture->value = value;
    fixture->milliseconds = milliseconds;
    fixture->status = fixture->after_wait;
    return (doe_objc_bool)fixture->signaled;
}

static doe_mtl_status block(wait_fixture *fixture, uint64_t timeout)
{
    return doe_mtl_objc_command_block(&fixture->runtime,&fixture->command,
        &fixture->event,UINT64_C(0x123456789abcdef0),timeout);
}

/* addCompletedHandler: receives the command, its exact selector and a block
 * that reports once to the caller's notify/data; nothing runs at registration. */
typedef struct handler_fixture {
    doe_mtl_objc runtime;
    int command, selector, pool;
    unsigned registrations, notified, pools, drains;
#if defined(__BLOCKS__)
    void (^handler)(void *);
#endif
} handler_fixture;
static handler_fixture *handlers;
static void *pool_push(void)
{
    ++handlers->pools;
    return &handlers->pool;
}
static void pool_pop(void *pool)
{
    assert(pool == &handlers->pool);
    ++handlers->drains;
}
#if defined(__BLOCKS__)
static void add_handler(void *receiver, void *selector, void (^handler)(void *))
{
    assert(receiver == &handlers->command && selector == &handlers->selector);
    ++handlers->registrations;
    handlers->handler = Block_copy(handler); /* As Metal does: the argument is a stack block. */
}
#endif
static void notified(void *data) { ++((handler_fixture *)data)->notified; }

#if defined(__BLOCKS__)
typedef struct finisher { wait_fixture *fixture; handler_fixture *handler; size_t terminal; } finisher;
static void *finish_command(void *data)
{
    const finisher *finish = data;
    const struct timespec delay = {0,20000000};
    nanosleep(&delay,NULL);
    finish->handler->handler(&finish->handler->command); /* Another command's end must not end this wait. */
    nanosleep(&delay,NULL);
    finish->fixture->status = finish->terminal;
    finish->handler->handler(&finish->handler->command);
    return NULL;
}
#endif

static void completed_handler(void)
{
    handler_fixture fixture = {0};
    handlers = &fixture;
    fixture.runtime.pool_push = pool_push;
    fixture.runtime.pool_pop = pool_pop;
    fixture.runtime.add_completed_handler = &fixture.selector;
#if defined(__BLOCKS__)
    fixture.runtime.handler_message = (doe_objc_message)add_handler;
    assert(doe_mtl_objc_completed_handler(&fixture.runtime,&fixture.command,notified,&fixture,NULL) == DOE_MTL_OK);
    assert(fixture.registrations == 1 && fixture.notified == 0 && fixture.pools == 1 && fixture.drains == 1);
    fixture.handler(&fixture.command);
    assert(fixture.notified == 1);
    Block_release(fixture.handler);
#else
    assert(doe_mtl_objc_completed_handler(&fixture.runtime,&fixture.command,notified,&fixture,NULL) == DOE_MTL_UNSUPPORTED);
    assert(fixture.notified == 0);
#endif
}

/* A command that does not signal the event: its completed handler ends the wait. */
static void unsignaled_wait(wait_fixture *fixture)
{
    fixture->status = 2;
#if defined(__BLOCKS__)
    const unsigned waits = fixture->waits;
    assert(doe_mtl_objc_command_block(&fixture->runtime,&fixture->command,NULL,0,2000000) == DOE_MTL_PENDING);
    handler_fixture handler = {0};
    handlers = &handler;
    handler.runtime.pool_push = pool_push;
    handler.runtime.pool_pop = pool_pop;
    handler.runtime.add_completed_handler = &handler.selector;
    handler.runtime.handler_message = (doe_objc_message)add_handler;
    assert(doe_mtl_objc_completed_handler(&handler.runtime,&handler.command,notified,&handler,NULL) == DOE_MTL_OK);
    for (size_t terminal = 4; terminal <= 5; ++terminal) {
        fixture->status = 3;
        finisher finish = {fixture, &handler, terminal};
        pthread_t thread;
        const time_t started = time(NULL);
        assert(!pthread_create(&thread,NULL,finish_command,&finish));
        assert(doe_mtl_objc_command_block(&fixture->runtime,&fixture->command,NULL,0,UINT64_MAX) == DOE_MTL_OK);
        assert(fixture->status == terminal && time(NULL) - started < 60);
        assert(!pthread_join(thread,NULL));
    }
    assert(handler.notified == 4 && fixture->waits == waits);
    Block_release(handler.handler);
#else
    assert(doe_mtl_objc_command_block(&fixture->runtime,&fixture->command,NULL,0,2000000) == DOE_MTL_UNSUPPORTED);
#endif
}

int main(void)
{
    completed_handler();
    wait_fixture fixture = {.status=2,.after_wait=2,.supported=true};
    fixture.runtime.status = &fixture.status_selector;
    fixture.runtime.size_call = command_status;
    fixture.runtime.responds = &fixture.responds_selector;
    fixture.runtime.responds_call = responds;
    fixture.runtime.queries.wait_until_value = &fixture.wait_selector;
    fixture.runtime.queries.event_wait = wait_event;
    assert(block(&fixture,0) == DOE_MTL_PENDING && !fixture.waits);
    assert(block(&fixture,999999) == DOE_MTL_PENDING && !fixture.waits);
    assert(block(&fixture,1999999) == DOE_MTL_PENDING && fixture.waits == 1);
    assert(fixture.milliseconds == 1 && fixture.value == UINT64_C(0x123456789abcdef0));
    fixture.signaled = true;
    assert(block(&fixture,UINT64_MAX) == DOE_MTL_OK);
    assert(fixture.milliseconds == UINT64_MAX / UINT64_C(1000000));
    /* A wake is not a completion verdict; pending status survives the signal. */
    assert(fixture.status == 2);
    fixture.signaled = false;
    fixture.after_wait = 5;
    assert(block(&fixture,1000000) == DOE_MTL_OK && fixture.status == 5);
    unsigned waits = fixture.waits;
    assert(block(&fixture,1000000) == DOE_MTL_OK && fixture.waits == waits);
    fixture.status = 4;
    assert(block(&fixture,1000000) == DOE_MTL_OK && fixture.waits == waits);
    fixture.status = 0;
    assert(block(&fixture,1000000) == DOE_MTL_COMPLETION_UNKNOWN && fixture.waits == waits);
    fixture.status = 3;
    fixture.after_wait = 0;
    assert(block(&fixture,1000000) == DOE_MTL_COMPLETION_UNKNOWN);
    fixture.status = 2;
    fixture.supported = false;
    waits = fixture.waits;
    assert(block(&fixture,1000000) == DOE_MTL_UNSUPPORTED && fixture.waits == waits);
    fixture.supported = true;
    assert(doe_mtl_objc_command_block(&fixture.runtime,&fixture.command,NULL,1,1000000) == DOE_MTL_UNSUPPORTED);
    unsignaled_wait(&fixture);
    fixture.status = 2;
    fixture.runtime.queries.event_wait = NULL;
    assert(block(&fixture,1000000) == DOE_MTL_UNSUPPORTED && fixture.waits == waits);
    puts("PASS bounded Metal event wait: exact handles/u64/BOOL, budgets, timeout, signal, terminal failure, unknown and unavailable selector; completed-handler registration and wake");
    return 0;
}
