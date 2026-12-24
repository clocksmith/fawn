/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "internal.h"
#include "unicode_identifiers.h"
#include <string.h>

static bool is_letter(unsigned char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
}
static bool is_digit(unsigned char c) { return c >= '0' && c <= '9'; }
static bool is_space(unsigned char c) { return c == ' ' || (c >= '\t' && c <= '\r'); }

/* A code point after ASCII and its bytes. No bytes: the text is not UTF-8. */
typedef struct { uint32_t value, bytes; } CodePoint;
static CodePoint code_point(const Source *source, size_t cursor) {
    static const uint32_t minimum[] = {0u, 0u, 0x80u, 0x800u, 0x10000u};
    const unsigned char first = (unsigned char)source->source[cursor];
    const uint32_t bytes = first >= 0xf0u ? 4u : first >= 0xe0u ? 3u : 2u;
    if (first < 0xc2u || first > 0xf4u || bytes > source->length - cursor) return (CodePoint){0u, 0u};
    uint32_t value = first & (0x7fu >> bytes);
    for (uint32_t i = 1u; i < bytes; ++i) {
        const unsigned char next = (unsigned char)source->source[cursor + i];
        if ((next & 0xc0u) != 0x80u) return (CodePoint){0u, 0u};
        value = value << 6u | (next & 0x3fu);
    }
    if (value < minimum[bytes] || value > 0x10ffffu || (value >= 0xd800u && value <= 0xdfffu)) return (CodePoint){0u, 0u};
    return (CodePoint){value, bytes};
}
static bool is_line_break(uint32_t value) {
    return (value >= '\n' && value <= '\r') || value == 0x85u || value == 0x2028u || value == 0x2029u;
}
uint32_t source_name_bytes(const Source *source, size_t cursor, bool start) {
    const unsigned char c = (unsigned char)source->source[cursor];
    if (c < 0x80u) return is_letter(c) || (!start && is_digit(c)) ? 1u : 0u;
    const CodePoint point = code_point(source, cursor);
    size_t first = 0u, end = sizeof(unicode_identifiers) / sizeof(*unicode_identifiers);
    while (point.bytes != 0u && first < end) {
        const size_t middle = first + (end - first) / 2u;
        const uint32_t *run = unicode_identifiers[middle];
        if (point.value < run[0]) end = middle;
        else if (point.value > (run[1] & ~XID_START)) first = middle + 1u;
        else return start && (run[1] & XID_START) == 0u ? 0u : point.bytes;
    }
    return 0u;
}

bool lex_source(Source *source, CompilerWorkspace *tokens) {
    size_t cursor = 0;
    tokens->token_count = 0;
    while (cursor < source->length) {
        const unsigned char c = (unsigned char)source->source[cursor];
        if (is_space(c)) { ++cursor; continue; }
        if (c == '/' && cursor + 1u < source->length) {
            if (source->source[cursor + 1u] == '/') {
                cursor += 2u;
                while (cursor < source->length) {
                    const unsigned char next = (unsigned char)source->source[cursor];
                    const CodePoint point = next < 0x80u ? (CodePoint){next, 1u} : code_point(source, cursor);
                    if (point.bytes == 0u) return source_error(source, DOE_COMPILER_PARSE_ERROR, cursor, "comment is not UTF-8 text");
                    if (is_line_break(point.value)) break;
                    cursor += point.bytes;
                }
                continue;
            }
            if (source->source[cursor + 1u] == '*') {
                const size_t start = cursor;
                size_t depth = 1u;
                cursor += 2u;
                while (cursor < source->length && depth != 0u) {
                    if (cursor + 1u < source->length && source->source[cursor] == '/' &&
                        source->source[cursor + 1u] == '*') { ++depth; cursor += 2u; }
                    else if (cursor + 1u < source->length && source->source[cursor] == '*' &&
                             source->source[cursor + 1u] == '/') { --depth; cursor += 2u; }
                    else ++cursor;
                }
                if (depth != 0u) return source_error(source, DOE_COMPILER_PARSE_ERROR, start,
                                                    "unterminated block comment");
                continue;
            }
        }
        const uint32_t name_start = source_name_bytes(source, cursor, true);
        if (c >= 0x80u && name_start == 0u) {
            const CodePoint point = code_point(source, cursor);
            if (is_line_break(point.value) || point.value == 0x200eu || point.value == 0x200fu) {
                cursor += point.bytes;
                continue;
            }
        }
        if (tokens->token_count == source->limits->tokens)
            return source_pool_error(source, DOE_COMPILER_POOL_TOKENS, (size_t)tokens->token_count+1u, cursor, "token capacity exceeded");
        Token token = { .kind = c, .offset = (uint32_t)cursor, .length = 1u };
        if (name_start != 0u) {
            token.kind = TOKEN_WORD;
            token.length = source_name_at(source, token.offset).length;
            cursor += token.length;
        } else if (is_digit(c) || (c == '.' && cursor + 1u < source->length &&
                                      is_digit((unsigned char)source->source[cursor + 1u]))) {
            token.kind = TOKEN_NUMBER;
            const bool hex = c == '0' && cursor + 1u < source->length &&
                (source->source[cursor + 1u] == 'x' || source->source[cursor + 1u] == 'X');
            ++cursor;
            while (cursor < source->length) {
                const unsigned char next = (unsigned char)source->source[cursor];
                const char previous = source->source[cursor - 1u];
                const bool exponent = hex ? (previous == 'p' || previous == 'P') :
                                            (previous == 'e' || previous == 'E');
                if (!is_letter(next) && !is_digit(next) && next != '.' &&
                    !((next == '+' || next == '-') && exponent)) break;
                ++cursor;
            }
            token.length = (uint32_t)(cursor - token.offset);
        } else {
            const unsigned char next = cursor + 1u < source->length ?
                (unsigned char)source->source[cursor + 1u] : 0u;
            if (c == '-' && next == '>') { token.kind = TOKEN_ARROW; token.length = 2u;
            } else if ((c == '<' || c == '>') && next == c) {
                token.kind = c == '<' ? TOKEN_SHIFT_LEFT : TOKEN_SHIFT_RIGHT;
                token.length = 2u;
                if (cursor + 2u < source->length && source->source[cursor + 2u] == '=') {
                    token.kind = c == '<' ? TOKEN_SHIFT_LEFT_ASSIGN : TOKEN_SHIFT_RIGHT_ASSIGN;
                    token.length = 3u;
                }
            } else if ((c == '&' || c == '|') && next == c) {
                token.kind = c == '&' ? TOKEN_AND : TOKEN_OR; token.length = 2u;
            } else if ((c == '+' || c == '-') && next == c) {
                token.kind = c == '+' ? TOKEN_INCREMENT : TOKEN_DECREMENT; token.length = 2u;
            } else if (next == '=' && strchr("=!<>+-*/%&|^", (int)c) != NULL) {
                switch (c) {
                    case '=': token.kind = TOKEN_EQUAL; break;
                    case '!': token.kind = TOKEN_NOT_EQUAL; break;
                    case '<': token.kind = TOKEN_LESS_EQUAL; break;
                    case '>': token.kind = TOKEN_GREATER_EQUAL; break;
                    case '+': token.kind = TOKEN_ADD_ASSIGN; break;
                    case '-': token.kind = TOKEN_SUB_ASSIGN; break;
                    case '*': token.kind = TOKEN_MUL_ASSIGN; break;
                    case '/': token.kind = TOKEN_DIV_ASSIGN; break;
                    case '%': token.kind = TOKEN_REM_ASSIGN; break;
                    case '&': token.kind = TOKEN_BIT_AND_ASSIGN; break;
                    case '|': token.kind = TOKEN_BIT_OR_ASSIGN; break;
                    case '^': token.kind = TOKEN_BIT_XOR_ASSIGN; break;
                    default: break;
                }
                token.length = 2u;
            } else if (strchr("@()<>:,;{}[].=+-*!/%&|^~", (int)c) == NULL) {
                return source_error(source, DOE_COMPILER_UNSUPPORTED, cursor,
                                    "character has no meaning in WGSL here");
            }
            cursor += token.length;
        }
        tokens->tokens[tokens->token_count++] = token;
    }
    tokens->tokens[tokens->token_count] = (Token){ .kind = TOKEN_END, .offset = (uint32_t)source->length };
    return true;
}
