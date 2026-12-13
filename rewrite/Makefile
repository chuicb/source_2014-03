# Elsword 2014-03 rewrite — codec + reference-vector builder
# Layout:
#   rewrite/codec/Serializer, rewrite/codec/KncSecurity  — ported original codec
#   rewrite/shims                                        — portability shims
#   ../KNCSDK/Include/cryptopp                           — original Crypto++ (built in place)
#   rewrite/refvec                                       — test-vector generator (original-format oracle)

REPO_ROOT := $(abspath ..)
SHIMS     := shims
CODEC     := codec
CRYPTOPP  := $(REPO_ROOT)/KNCSDK/Include/cryptopp

CXX ?= g++
CC  ?= gcc

# shims BEFORE KNCSDK/Include so shims/ToString.h wins over the Windows original.
INC := -I$(SHIMS) -I$(CODEC) -I$(CODEC)/Serializer -I$(REPO_ROOT)/KNCSDK/Include

CXXFLAGS := -std=gnu++14 -O1 -g -pthread -fpermissive \
            -Wall -Wno-unused-variable -Wno-unused-but-set-variable \
            -Wno-unused-function -Wno-sign-compare -Wno-write-strings \
            -Wno-deprecated-declarations -Wno-parentheses -Wno-char-subscripts \
            -Wno-misleading-indentation -Wno-class-memaccess -Wno-implicit-fallthrough \
            -Wno-maybe-uninitialized -Wno-nonnull -Wno-switch -Wno-pedantic \
            -Wno-invalid-source-encoding -Wno-unknown-pragmas -Wno-attributes
CFLAGS   := -O1 -g -w

# ---- Crypto++ (original sources, built in place) ----
# Excluded: files with main() or MSVC/dll aggregation units.
CP_EXCLUDE := fipsalgt.cpp test.cpp bench.cpp bench2.cpp datatest.cpp \
              regtest.cpp fipstest.cpp dlltest.cpp validat1.cpp validat2.cpp \
              validat3.cpp simple.cpp pch.cpp adhoc.cpp \
              3way.cpp rc2.cpp shark.cpp
CP_SRCS := $(filter-out $(addprefix $(CRYPTOPP)/,$(CP_EXCLUDE)),$(wildcard $(CRYPTOPP)/*.cpp))
CP_OBJS := $(patsubst $(CRYPTOPP)/%.cpp,build/cryptopp/%.o,$(CP_SRCS))

# ---- zlib (bundled with Serializer) ----
Z_SRCS := $(wildcard $(CODEC)/Serializer/zlib/*.c)
Z_OBJS := $(patsubst $(CODEC)/Serializer/zlib/%.c,build/zlib/%.o,$(Z_SRCS))

# ---- ported codec ----
SER_SRCS := $(wildcard $(CODEC)/Serializer/*.cpp)
SEC_SRCS := $(wildcard $(CODEC)/KncSecurity/*.cpp)
SER_OBJS := $(patsubst $(CODEC)/Serializer/%.cpp,build/codec/%.o,$(SER_SRCS))
SEC_OBJS := $(patsubst $(CODEC)/KncSecurity/%.cpp,build/codec/%.o,$(SEC_SRCS))

CODEC_OBJS := $(SER_OBJS) $(SEC_OBJS) $(Z_OBJS)
CRYPTOPP_LIB := build/libcryptopp.a

.PHONY: all clean refvec
all: refvec

$(CRYPTOPP_LIB): $(CP_OBJS)
	@mkdir -p $(dir $@)
	ar rcs $@ $^

build/cryptopp/%.o: $(CRYPTOPP)/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(INC) -c $< -o $@

build/zlib/%.o: $(CODEC)/Serializer/zlib/%.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

build/codec/%.o: $(CODEC)/Serializer/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(INC) -c $< -o $@

build/codec/%.o: $(CODEC)/KncSecurity/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(INC) -c $< -o $@

refvec: build/refvec
build/refvec: refvec/refvec.cpp $(CODEC_OBJS) $(CRYPTOPP_LIB)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(INC) refvec/refvec.cpp $(CODEC_OBJS) $(CRYPTOPP_LIB) -pthread -o $@

clean:
	rm -rf build

# ------------------------------------------------------------------ Phase 1+2+3
SERVER_SRCS := server/main.cpp server/session.cpp server/event.cpp \
               server/packets.cpp server/authdb.cpp server/unitdb.cpp \
               server/udpecho.cpp server/wire3.cpp server/wire4.cpp \
               server/wire5.cpp server/wire6.cpp server/wire7.cpp \
               server/wire8.cpp server/settle.cpp \
               server/room.cpp server/party.cpp server/trade.cpp
CLIENT_SRCS := testclient/testclient.cpp server/event.cpp server/packets.cpp
INC_SERVER  := $(INC) -Iserver -I.

# ---- SQLite (amalgamation, vendored in third_party/sqlite) ----
# NOTE: SQLITE_OBJ must be defined before PHASE_DEPS (:= expands immediately).
SQLITE_DIR := third_party/sqlite
SQLITE_OBJ := build/sqlite/sqlite3.o
$(SQLITE_OBJ): $(SQLITE_DIR)/sqlite3.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -DSQLITE_THREADSAFE=1 -c $< -o $@

PHASE_DEPS  := $(CODEC_OBJS) $(CRYPTOPP_LIB) $(SQLITE_OBJ)

build/server/%.o: server/%.cpp
	@mkdir -p build/server
	$(CXX) $(CXXFLAGS) -MMD -MP $(INC_SERVER) -c $< -o $@

build/testclient/%.o: testclient/%.cpp
	@mkdir -p build/testclient
	$(CXX) $(CXXFLAGS) -MMD -MP $(INC_SERVER) -c $< -o $@

build/rewrite_server: $(patsubst %.cpp,build/server/%.o,$(notdir $(SERVER_SRCS))) $(PHASE_DEPS)
	$(CXX) $(CXXFLAGS) -o $@ $(patsubst %.cpp,build/server/%.o,$(notdir $(SERVER_SRCS))) $(PHASE_DEPS) -pthread

CLIENT_OBJS := build/testclient/testclient.o build/server/event.o build/server/packets.o \
               build/server/wire3.o build/server/wire4.o build/server/wire5.o \
               build/server/wire6.o build/server/wire7.o build/server/wire8.o
build/rewrite_testclient: $(CLIENT_OBJS) $(PHASE_DEPS)
	$(CXX) $(CXXFLAGS) -o $@ $(CLIENT_OBJS) $(PHASE_DEPS) -pthread

server: build/rewrite_server
testclient: build/rewrite_testclient
.PHONY: server testclient

# ---- Phase 22: KLottery RNG sequence parity (boost minstd42 golden) ----
build/lottery_golden: tools/lottery_golden.cpp server/lottery_rng.h
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -Iserver tools/lottery_golden.cpp -o $@

lottery_golden: build/lottery_golden
	./build/lottery_golden
.PHONY: lottery_golden

# header dependencies generated by -MMD (prevents stale-object ODR crashes)
-include $(shell find build -name "*.d" 2>/dev/null)
