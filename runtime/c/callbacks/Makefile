CC = gcc
CXX = g++
AR = ar
include $(dir $(lastword $(MAKEFILE_LIST)))../build-root.mk
BUILD ?= $(DOE_C_TMP)/callbacks
FUTURES_ARCHIVE ?= $(DOE_C_TMP)/futures/libdoe_futures.a
CPPFLAGS += -Iinclude -I../futures/include
CFLAGS += -std=c11 -O2 -g -fPIC -Wall -Wextra -Wpedantic -Wconversion -Werror -pthread
CXXFLAGS += -std=c++17 -O2 -g -Wall -Wextra -Wpedantic -Werror -fno-exceptions -fno-rtti -pthread
LDLIBS += -pthread
.PHONY: all check
all: $(BUILD)/libdoe_callbacks.a
$(BUILD):
	mkdir -p $@
$(BUILD)/callbacks.o: src/callbacks.c include/doe_callbacks.h ../futures/include/doe_futures.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -c $< -o $@
$(BUILD)/libdoe_callbacks.a: $(BUILD)/callbacks.o
	$(AR) rcs $@ $^
# Only when it is missing; `make -C .. check-build` builds every owner in order.
$(FUTURES_ARCHIVE):
	$(MAKE) --no-print-directory -C ../futures BUILD='$(abspath $(@D))' all
$(BUILD)/test_api: tests/test_api.c $(BUILD)/libdoe_callbacks.a $(FUTURES_ARCHIVE)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(BUILD)/libdoe_callbacks.a $(FUTURES_ARCHIVE) $(LDFLAGS) $(LDLIBS) -o $@
$(BUILD)/test_cpp: tests/test_cpp.cpp $(BUILD)/libdoe_callbacks.a $(FUTURES_ARCHIVE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(BUILD)/libdoe_callbacks.a $(FUTURES_ARCHIVE) $(LDFLAGS) $(LDLIBS) -o $@
check: $(BUILD)/test_api $(BUILD)/test_cpp
	$(BUILD)/test_api
	$(BUILD)/test_cpp

# The calls that src/callbacks.c makes to these futures functions go to the test's
# versions. Renaming them at compile time works with every linker; --wrap does not.
FAULTED = doe_future_new_id doe_future_register doe_future_mark_ready \
          doe_future_finish doe_future_completion_deinit
$(BUILD)/callbacks_faulted.o: src/callbacks.c include/doe_callbacks.h ../futures/include/doe_futures.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(foreach name,$(FAULTED),-D$(name)=__wrap_$(name)) -c $< -o $@
$(BUILD)/test_faults: tests/test_faults.c $(BUILD)/callbacks_faulted.o $(FUTURES_ARCHIVE)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(foreach name,$(FAULTED),-D__real_$(name)=$(name)) $< $(BUILD)/callbacks_faulted.o $(FUTURES_ARCHIVE) $(LDFLAGS) $(LDLIBS) -o $@
# Each fault must stop the process in the operation named after it. The test also
# aborts for an unknown fault, so the exit status alone proves nothing.
check-faults: $(BUILD)/test_faults
	@ulimit -c 0; \
	expect() { \
	  if said=$$($(BUILD)/test_faults "$$1" 2>&1); then echo "$$1: did not stop"; exit 1; fi; \
	  case "$$said" in *"C callbacks $$2 failed closed"*) ;; *) echo "$$1: stopped elsewhere: $$said"; exit 1;; esac; \
	}; \
	expect identity "instance identity"; \
	expect register "register completion"; \
	expect ready-after "publish readiness"; \
	expect finish-after "finish completion"; \
	expect deinit "completion deinit"; \
	echo "callback faults: all five stopped in their own operation"
.PHONY: check-faults
check: check-faults
