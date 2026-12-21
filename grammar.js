/**
 * @file Hew grammar for tree-sitter
 * @author Hew Contributors
 * @license Apache-2.0
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

// Binary tiers follow hew-parser precedence.rs (loosest first). All sit above
// lambda bodies (2) and `handle` (1).
const PREC = {
  COALESCE: 3,    // ?? (right-associative)
  RANGE: 4,       // .. ..=
  OR: 5,          // ||
  AND: 6,         // &&
  EQ: 7,          // == != is
  REL: 8,         // < <= > >=
  BIT_OR: 9,      // |
  BIT_XOR: 10,    // ^
  BIT_AND: 11,    // &
  SHIFT: 12,      // << >>
  ADD: 13,        // + - &+ &-
  MUL: 15,        // * / % &*
  CAST: 16,       // as (below every prefix: `-x as T` is `(-x) as T`)
  UNARY: 17,      // ! - ~ clone
  TRY: 18,        // ?
  TASK: 19,       // await fork
  POSTFIX: 20,    // . () []
  FIELD: 20,      // field access (same left-associative postfix tier)
};

// Retired keywords remain reserved. Macro token trees can still carry them
// verbatim, but `race [call()]` must not parse as an indexed identifier.
const retired = ['race', 'simple_one_for_one'];

export default grammar({
  name: "hew",

  extras: $ => [/\s/, $.line_comment, $.block_comment],

  word: $ => $.identifier,

  // A typed parameter cannot be named `self`, even without a receiver rule.
  reserved: {
    global: _ => retired,
    parameter: _ => ['self', ...retired],
  },

  // Inlining keeps each operator's precedence on its right operand.
  inline: $ => [$._binary_operand],

  conflicts: $ => [
    [$._block_arm_value, $._callable_expression],
    [$._block_arm_value, $.fork_expression],
    [$.if_statement, $._callable_expression],
    [$.match_statement, $._callable_expression],
    [$.block_like_statement, $._callable_expression],
    [$.block_like_statement, $.fork_expression],
    [$._callable_expression, $.struct_init],
    [$.block, $.map_literal],
    [$._callable_expression, $._member_object, $.path_expression],
    [$._callable_expression, $._member_object],
    [$.qualified_expression, $.field_expression],
    [$.generic_apply_expression, $.bare_generic_call_expression],
    [$.actor_spawn],
    [$.trait_bound],
    // `-> fn() fails E` — the short `fails E` may belong to the inner callable
    // type or to the enclosing declaration's return clause; GLR keeps both.
    [$.function_type],
    [$.actor_type],
    // `where P , (` — after a where-predicate's trailing comma, a `(` may begin
    // either another predicate (a parenthesized/tuple type) or a record's tuple
    // body `( T, … )`; GLR explores both and only the valid continuation lives.
    [$.where_clause],
    // `return error` — a failure return or a binding named `error`; the next
    // token decides, and a payload that fits both reads as the failure return.
    [$.return_error_expression, $._callable_expression],
    // `import a.b.c` — at each `.` the parser cannot tell (within LR(1))
    // whether another path segment or the import selection follows; GLR explores
    // both and only the valid continuation survives.
    [$.module_path],
    // `expr as Name.Field` — the `.` may extend a qualified (scoped) type or be
    // a field access on the cast result. The real parser parses the type
    // greedily (`x as net.NetError`); field access on a cast needs parens.
    [$._type, $.scoped_type],
    // `expr as Name.Field<...>` — `<` may open the scoped type's type-arg list
    // or be a comparison on the cast result; the real parser takes type args
    // greedily (mirrors generic_type's prec(1)).
    [$.scoped_type],
  ],

  rules: {
    // Extern blocks take neither visibility nor attributes. Attributes belong
    // on the function declarations inside the block.
    source_file: $ => repeat(choice($._item, $.extern_block)),

    // ---- Items ----

    _item: $ => seq(
      repeat($.attribute),
      optional($.visibility),
      choice(
        $.import_declaration,
        $.const_declaration,
        $.struct_declaration,
        $.tuple_type_declaration,
        $.enum_declaration,
        $.trait_declaration,
        $.impl_declaration,
        $.function_declaration,
        $.gen_function_declaration,
        $.actor_declaration,
        $.interface_declaration,
        $.supervisor_declaration,
        $.machine_declaration,
        $.type_alias,
        $.macro_declaration,
        $.macro_invocation,
      ),
    ),

    attribute: $ => seq(
      '#', '[', field('name', $.identifier),
      repeat(seq('.', field('name', $.identifier))),
      optional(seq('(', repeat($._macro_token), ')')), ']',
    ),

    macro_declaration: $ => seq(
      'macro', field('name', $.identifier), '{', repeat1($.macro_rule), '}',
    ),

    macro_rule: $ => seq(
      choice(
        field('pattern', $.macro_pattern),
        seq('#', '[', field('pattern', $.macro_pattern), ']', $.macro_function_capture),
      ),
      '=>', field('category', choice('expr', 'items')),
      field('template', $.macro_template),
    ),

    macro_pattern: $ => seq('(', repeat($._macro_token), ')'),
    macro_template: $ => seq('{', repeat($._macro_token), '}'),

    macro_function_capture: $ => seq(
      $.macro_variable, ':', choice('fn', 'method'), optional('fails'),
    ),

    macro_variable: $ => prec(1, seq('$', $.identifier)),

    token_tree: $ => choice(
      seq('(', repeat($._macro_token), ')'),
      seq('[', repeat($._macro_token), ']'),
      seq('{', repeat($._macro_token), '}'),
    ),

    // Expansion owns fragment and repetition checks; these remain balanced tokens.
    _macro_token: $ => choice(
      $.token_tree, $.macro_variable, $.identifier, $._literal, ...retired,
      alias($.macro_interpolated_string, $.interpolated_string),
      ',', ';', ':', '.', '@', '#', '$',
      '+', '-', '*', '/', '%', '!', '~', '&', '|', '^',
      '=', '<', '>', '?', '??', '?.', '=>', '->', '..', '..=',
      '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
      '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=',
      '&+', '&-', '&*',
    ),

    macro_interpolated_string: $ => seq(
      $.fstring_start,
      repeat(choice(
        alias($.interpolated_string_content, $.string_content),
        $.escape_sequence,
        alias($.macro_interpolation, $.interpolation),
      )),
      '"',
    ),

    macro_interpolation: $ => seq(token.immediate('{'), repeat($._macro_token), '}'),

    // Import (hew-parser: import item):
    //   Import     = "import" ( StringLit | ModulePath ( "." ImportSelection )? ) ";"
    //   ModulePath = Ident { "." Ident }
    //   ImportSelection = "{" ImportName { "," ImportName } "}"
    //   ImportName = Ident ( "as" Ident )?
    // A bare trailing Ident is NOT a valid spec — a single name uses the brace
    // form `import m.{ Name };`. The path/selection tail is right-recursive so the
    // token after each `.` (another Ident vs `{`) disambiguates within
    // LR(1); a left-recursive sep1 reduces the path too early and breaks
    // N-segment (>=3) paths.
    import_declaration: $ => seq(
      'import',
      choice(
        $.string_literal,
        seq($.module_path, optional(seq('.', $._import_selection))),
      ),
      // A complete module path may carry an alias (`import a.b as c`).
      // Explicit selection members carry their own aliases instead.
      optional(seq('as', field('alias', $.identifier))),
      ';',
    ),

    module_path: $ => seq(
      $.identifier,
      repeat(seq('.', $.identifier)),
    ),

    _import_selection: $ => seq('{', sep1($.import_name, ','), optional(','), '}'),

    import_name: $ => seq(
      field('name', $.identifier),
      optional(seq('as', field('alias', $.identifier))),
    ),

    const_declaration: $ => seq(
      'const',
      field('name', $.identifier),
      ':',
      field('type', $._type),
      '=',
      field('value', $.expression),
      ';',
    ),

    type_alias: $ => seq(
      'type',
      field('name', $.identifier),
      optional($.type_parameters),
      '=',
      field('type', $._type),
      ';',
    ),

    // A type body holds fields; methods belong in a sibling impl block. The alias form
    // `type Name = Type;` is handled separately by `type_alias`.
    struct_declaration: $ => seq(
      'type',
      field('name', $.identifier),
      optional($.type_parameters),
      optional($.where_clause),
      field('body', $.struct_body),
    ),

    struct_body: $ => seq('{', repeat(choice(
      $.struct_field,
      alias($._private_struct_field, $.struct_field),
      $.reserved_declaration,
    )), '}'),

    // StructFieldDecl / WireStructFieldDecl (grammar.ebnf:68, 76):
    // `Attribute* Ident ":" Type ("@" IntLit)? WireAttr* ";"`.
    // The real parser attaches `@N` tags and trailing wire modifiers to a normal
    // `type` declaration when a `#[wire]` attribute is present.
    struct_field: $ => seq(
      repeat($.attribute),
      $._struct_field_value,
      optional(seq('@', $.integer_literal)),
      repeat($.wire_attribute),
      ';',
    ),

    _private_struct_field: $ => seq(
      repeat($.attribute),
      field('visibility', $.field_visibility),
      $._struct_field_value,
      ';',
    ),

    _struct_field_value: $ => seq(
      // The modifier is contextual. The same word before a colon is a name.
      field('name', choice($.identifier, alias('private', $.identifier))),
      ':',
      field('type', $._type),
    ),

    field_visibility: _ => 'private',

    // `type Name(T, T, ...);` — positional/tuple record. The bare `record`
    // keyword form (both named- and tuple-body) was removed from the
    // compiler ("record has been removed; use `type Name { ... }` instead");
    // the tuple-positional shape survives under the `type` keyword, dispatched
    // by the parser's `is_tuple_type_lookahead` (hew-parser items.rs:441-457,
    // parse_record_decl at items.rs:941-983). The named-body form is just
    // `struct_declaration` (`type Name { field: T, ... }`).
    tuple_type_declaration: $ => seq(
      'type',
      field('name', $.identifier),
      optional($.type_parameters),
      optional($.where_clause),
      '(', sep1($._type, ','), optional(','), ')', ';',
    ),

    enum_declaration: $ => seq(
      optional('indirect'),
      'enum',
      field('name', $.identifier),
      optional($.type_parameters),
      optional($.where_clause),
      field('body', $.enum_body),
    ),

    enum_body: $ => seq('{', repeat(choice($.variant, $.reserved_declaration)), '}'),

    // A `#[wire]` / `#[serial]` enum tags each variant with `@N` after its
    // payload: `Pending @0;`, `Push(i64) @1;`, `Move { x: i32; } @2;`.
    // A struct variant ends at `}` unless it carries a tag.
    variant: $ => seq(
      field('name', $.identifier),
      choice(
        seq(optional($.variant_tag), ';'),
        seq('(', sep1($._type, ','), optional(','), ')', optional($.variant_tag), ';'),
        seq('{', repeat($.struct_field), '}', optional(seq($.variant_tag, ';'))),
      ),
    ),

    variant_tag: $ => seq('@', $.integer_literal),

    // NOTE: the legacy bare `wire` keyword item form (`wire struct/enum/type
    // Name { … }`) was removed from the compiler in hew commit 60c50daef
    // ("refactor(parser): remove the wire keyword surface in favor of #[wire]").
    // The current surface is `#[wire] type Name { … }` / `#[wire] enum Name { … }`:
    // both struct-shaped and enum-shaped wire types use the generic `#[wire]`
    // attribute on ordinary `type` / `enum` declarations.

    // `reserved @N, @M;` inside a `#[wire] type` or enum body reserves wire tag
    // numbers (hew-parser wire.rs:222-248 expects `@` markers, comma-separated,
    // terminated by `;`). The old parenthesised `reserved(N, M);` form is not
    // accepted by the compiler.
    reserved_declaration: $ => seq(
      'reserved', sep1(seq('@', $.integer_literal), ','), ';',
    ),

    // @sync:wire_attributes — per-field modifiers on a `#[wire] type` field
    // (hew-parser wire.rs:53-117). `optional`/`deprecated` are real keyword
    // tokens; `repeated`/`since`/`json`/`yaml`/`json_name`/`yaml_name` are
    // contextual identifiers recognised only in wire-field modifier position.
    wire_attribute: $ => choice(
      'optional', 'deprecated', 'repeated',
      seq('since', $.integer_literal),
      seq('json', '(', $.string_literal, ')'),
      seq('yaml', '(', $.string_literal, ')'),
      seq('json_name', '=', $.string_literal),
      seq('yaml_name', '=', $.string_literal),
    ),

    // ---- Traits & Impls ----

    trait_declaration: $ => seq(
      'trait',
      field('name', $.identifier),
      optional($.type_parameters),
      optional(seq(':', $.trait_bounds)),
      optional($.where_clause),
      '{',
      repeat(seq(repeat($.attribute), $._trait_item)),
      '}',
    ),

    _trait_item: $ => choice(
      $.trait_function_signature,
      $.associated_type,
    ),

    trait_function_signature: $ => seq(
      'fn',
      optional($.trait_method_effect),
      field('name', $.identifier),
      optional($.type_parameters),
      '(',
      optional($.parameters),
      ')',
      optional($.return_type),
      optional($.where_clause),
      choice(';', field('body', $.block)),
    ),

    trait_method_effect: $ => seq('[', 'suspends', ']'),

    associated_type: $ => seq(
      'type',
      field('name', $.identifier),
      optional(seq(':', $.trait_bounds)),
      optional(seq('=', $._type)),
      ';',
    ),

    // ImplDecl (spec grammar.ebnf:119-120) — trait impls AND inherent impls:
    //   "impl" TypeParams? TraitBound "for" Type WhereClause? "{" ... "}"
    //   "impl" TypeParams? Type WhereClause? "{" ... "}"
    // When `for` is present the first type is the trait and the second is the
    // self type; otherwise the single type is the inherent self type. Impl-body
    // fns may carry visibility (hew-parser/src/parser.rs:2939 parse_impl_decl).
    impl_declaration: $ => seq(
      'impl',
      optional($.type_parameters),
      field('type', $._type),
      optional(seq('for', field('self_type', $._type))),
      optional($.where_clause),
      '{',
      repeat(seq(
        repeat($.attribute),
        optional($.visibility),
        choice($.function_declaration, $.associated_type_impl),
      )),
      '}',
    ),

    associated_type_impl: $ => seq('type', $.identifier, '=', $._type, ';'),

    // ---- Functions ----

    function_declaration: $ => seq(
      'fn',
      field('name', $.identifier),
      optional($.type_parameters),
      '(',
      optional($.parameters),
      ')',
      optional($.return_type),
      optional($.where_clause),
      field('body', $.block),
    ),

    gen_function_declaration: $ => seq(
      'gen',
      'fn',
      field('name', $.identifier),
      optional($.type_parameters),
      '(',
      optional($.parameters),
      ')',
      optional(choice(
        seq('->', field('yield_type', $._type), optional($.failure_return)),
        $.failure_return,
      )),
      optional($.where_clause),
      field('body', $.block),
    ),

    parameters: $ => seq(sep1($.parameter, ','), optional(',')),

    // Param (hew-parser `parse_params_with_implicit_self_and_context`) admits
    // `consume` and then `var`, independently and in that order. `consume` is
    // the affine FFI/resource ownership modifier, e.g.
    // `fn hew_handle_free(consume h: Handle);`, and `consume var items: T`
    // is accepted — `var consume` is not.
    // In trait/impl method position a leading bare receiver is also accepted:
    // `self`, `var self`, or `consume self` — all without a type annotation, as
    // `Self`-typed receiver sugar (hew-parser/src/parser/types.rs
    // `eat_consume_self_receiver`). `consuming self` is refused by the compiler
    // with a fix-it and `this` is an ordinary identifier.
    parameter: $ => choice(
      $.self_parameter,
      seq($._typed_parameter, optional(seq('=', field('default', $.expression)))),
    ),

    _typed_parameter: $ => seq(
      optional('consume'),
      optional('var'),
      field('name', choice(reserved('parameter', $.identifier), alias('consume', $.identifier))),
      ':',
      field('type', $._type),
    ),

    self_parameter: $ => seq(
      optional(choice('var', 'consume')),
      $.self,
    ),

    // `-> T`, `-> T fails E`, or the short `fails E` (a `() fails E` function).
    return_type: $ => prec.right(choice(
      seq('->', $._type, optional($.failure_return)),
      $.failure_return,
    )),

    failure_return: $ => seq('fails', field('error', $._type)),

    // Visibility = "pub" | "package" (spec grammar.ebnf:53; both standalone
    // keywords per hew-parser/src/parser.rs:1863 parse_visibility).
    visibility: $ => choice('pub', 'package'),

    // ---- Actors ----

    actor_declaration: $ => seq(
      'actor',
      field('name', $.identifier),
      optional($.type_parameters),
      optional(seq(':', $.trait_bounds)),
      optional($.where_clause),
      '{',
      repeat(choice(
        $.actor_init,
        $.actor_field,
        $.mailbox_declaration,
        // Receive handlers carry the same declaration attributes as actor
        // methods (for example, `#[every(1s)] receive fn tick() { ... }`).
        // Keep the attributes at the actor-member boundary: the real parser
        // stores them on the handler declaration rather than treating them as
        // standalone items.
        seq(repeat($.attribute), $.receive_function),
        seq(repeat($.attribute), $.receive_gen_function),
        seq(repeat($.attribute), $.function_declaration),
        seq(repeat($.attribute), $.gen_function_declaration),
      )),
      '}',
    ),

    actor_init: $ => seq(
      'init',
      '(',
      optional($.parameters),
      ')',
      $.block,
    ),

    mailbox_declaration: $ => seq(
      'mailbox',
      choice(
        seq('unbounded', ';'),
        seq(field('capacity', $.expression), ';'),
        seq('{', repeat1($.mailbox_field), '}'),
      ),
    ),

    mailbox_field: $ => seq(
      choice(
        seq('capacity', ':', field('capacity', $.expression)),
        seq('waiters', ':', field('waiters', $.expression)),
        seq('overflow', ':', $.overflow_kind),
        seq('fallback', ':', choice('drop_new', 'drop_old', 'fail')),
      ),
      ';',
    ),

    // @sync:overflow_kinds
    overflow_kind: $ => choice(
      'block', 'drop_new', 'drop_old', 'fail',
      seq('coalesce', '(', $.identifier, ')'),
    ),

    // Actor state uses the same declaration terminator as record fields.
    actor_field: $ => seq(
      choice('let', 'var'),
      field('name', $.identifier),
      ':',
      field('type', $._type),
      optional(seq('=', $.expression)),
      ';',
    ),

    interface_declaration: $ => seq(
      'interface',
      field('name', $.identifier),
      optional($.type_parameters),
      optional(seq(':', $.trait_bounds)),
      '{',
      repeat($.receive_signature),
      '}',
    ),

    receive_signature: $ => seq(
      'receive',
      'fn',
      field('name', $.identifier),
      '(',
      optional($.parameters),
      ')',
      optional($.return_type),
      ';',
    ),

    receive_function: $ => seq(
      'receive',
      'fn',
      field('name', $.identifier),
      optional($.type_parameters),
      '(',
      optional($.parameters),
      ')',
      optional($.return_type),
      optional($.where_clause),
      field('body', $.block),
    ),

    receive_gen_function: $ => seq(
      'receive',
      'gen',
      'fn',
      field('name', $.identifier),
      optional($.type_parameters),
      '(',
      optional($.parameters),
      ')',
      optional(choice(
        seq('->', field('yield_type', $._type), optional($.failure_return)),
        $.failure_return,
      )),
      optional($.where_clause),
      field('body', $.block),
    ),

    // ---- Supervisors ----

    supervisor_declaration: $ => seq(
      'supervisor',
      field('name', $.identifier),
      optional($.type_parameters),
      optional(seq(
        '(',
        optional($.parameters),
        ')',
      )),
      '{',
      repeat(choice($.child_spec, $.supervisor_field)),
      '}',
    ),

    supervisor_field: $ => choice(
      seq('strategy', ':', field('strategy', $.supervisor_strategy_value), ';'),
      seq('intensity', ':', field('restarts', $.expression), 'within', field('window', $.expression), ';'),
      seq('backoff', ':', field('backoff', $.expression), ';'),
    ),

    // A `children` set holds members started at run time
    // (hew-parser actor_machine_supervisor.rs `parse_supervisor_decl`).
    child_spec: $ => seq(
      choice('child', 'children'),
      field('name', $.identifier),
      ':',
      field('actor', $._type),
      optional($.spawn_keys),
      repeat($.child_clause),
      ';',
    ),

    child_clause: $ => choice(
      seq('count', ':', field('count', $.expression)),
      seq('max', ':', field('max', $.expression)),
      // @sync:restart_permanence
      seq('restart', ':', choice('permanent', 'transient', 'temporary')),
      seq('backoff', ':', field('backoff', $.expression)),
      seq('stop', ':', $.expression),
      seq('wired_to', ':', '{', repeat(seq($.identifier, optional(seq(':', $.identifier)), optional(','))), '}'),
    ),

    // @sync:duration_suffixes
    duration_literal: $ => token(seq(/[0-9][0-9_]*(\.[0-9][0-9_]*)?/, choice('ns', 'us', 'ms', 's', 'm', 'h'))),

    // ---- Machines ----

    machine_declaration: $ => seq(
      'machine',
      field('name', $.identifier),
      optional($.machine_type_parameters),
      optional($.where_clause),
      '{',
      field('events_header', $.machine_events_header),
      optional(field('emits_header', $.machine_emits_header)),
      repeat(choice(
        $.machine_state,
        $.machine_parallel_state,
        $.machine_transition,
        $.machine_default,
      )),
      '}',
    ),

    // Bodyless event and state declarations end with semicolons.
    machine_events_header: $ => seq(
      'events',
      '{',
      repeat($.machine_event_decl),
      '}',
    ),

    machine_event_decl: $ => seq(
      field('name', $.identifier),
      choice(';', seq('{', repeat($.struct_field), '}')),
    ),

    // Output events use the same declaration terminators as inputs.
    // Output events carry the same optional payload shape as inputs
    // (hew-parser actor_machine_supervisor.rs `parse_machine_event_fields`).
    machine_emits_header: $ => seq(
      'emits',
      '{',
      repeat($.machine_event_decl),
      '}',
    ),

    // Hierarchy is authored here; the compiler checks initial-child and
    // final-state constraints after parsing.
    machine_state: $ => seq(
      optional('final'),
      'state',
      field('name', $.identifier),
      choice(
        ';',
        seq(
          '{',
          repeat(choice(
            $.struct_field,
            seq('entry', field('entry_body', $.block)),
            seq('exit', field('exit_body', $.block)),
            $.machine_composite_member,
            $.machine_initial,
            $.machine_transition,
          )),
          '}',
        ),
      ),
    ),

    // [ "initial" ] StateDecl — direct leaf or compound child
    machine_composite_member: $ => seq(
      optional('initial'),
      choice($.machine_state, $.machine_parallel_state),
    ),

    machine_parallel_state: $ => seq(
      'parallel', 'state', field('name', $.identifier), '{',
      repeat(choice(
        $.struct_field,
        seq('entry', field('entry_body', $.block)),
        seq('exit', field('exit_body', $.block)),
        $.machine_region,
        $.machine_transition,
      )),
      '}',
    ),

    machine_region: $ => seq(
      'region', field('name', $.identifier), '{',
      repeat(choice($.machine_composite_member, $.machine_initial, $.machine_transition)),
      '}',
    ),

    machine_initial: $ => seq(
      'initial',
      field('value', choice(
        $.identifier, $.struct_init, $.generic_struct_init,
        $.contextual_variant_expression, $.contextual_variant_record_init,
      )),
      ';',
    ),

    // on EventIdent [ "{" Ident { "," Ident } "}" ] : Source => Target
    //   [ "reenter" | "history" ] [ "when" Expr ] TransitionBody
    // Source = Ident ( "." Ident )* | "_"  (hew-parser/src/parser/actor_machine_supervisor.rs
    //   parse_state_pattern: a leading "." is rejected on the source; a
    //   qualified ancestry is retained and checked)
    // Target = Ident ( "." Ident )* | "." Ident | "_" (the contextual
    //   form is the bare-variant target the checker's fix-it steers authors
    //   towards; "._" is rejected, so the wildcard stays plain "_")
    // TransitionBody = ";" | "{" FieldInitList "}" | Block
    //   The `{ FieldInitList }` form supplies the target state's payload, e.g.
    //   `=> Holding { handle: handle }` or `=> .Holding { handle: handle }`.
    machine_transition: $ => seq(
      choice(
        seq('on', choice(
          seq(field('event', $.identifier), optional(seq('{', field('payload_bindings', sep1($.identifier, ',')), optional(','), '}'))),
          field('trigger', 'completion'),
        )),
        field('trigger', 'always'),
      ),
      ':',
      field('source', choice(seq($.identifier, repeat(seq('.', $.identifier))), '_')),
      '=>',
      field('target', choice(seq($.identifier, repeat(seq('.', $.identifier))), $.contextual_variant_expression, '_')),
      optional(choice(seq('reenter', optional('history')), seq('history', optional('reenter')))),
      optional(seq('when', field('guard', $.expression))),
      // A bodyless transition needs a semicolon; a body ends at `}`.
      choice(
        ';',
        // A lone shorthand `{ name }` is the block yielding `name`, so a
        // payload opens with a written field or with a shorthand field and
        // `,` (hew-parser `is_struct_init_body`).
        field('payload', seq(
          '{',
          choice(
            seq(
              alias($._written_field_initializer, $.field_initializer),
              repeat(seq(',', $.field_initializer)),
              optional(','),
            ),
            seq(
              alias($._shorthand_field_initializer, $.field_initializer),
              ',',
              optional(seq(sep1($.field_initializer, ','), optional(','))),
            ),
          ),
          '}',
        )),
        field('body', $.block),
      ),
    ),

    // default { state }  — covers all remaining uncovered (state, event) cells
    machine_default: $ => seq(
      'default',
      '{',
      'state',
      '}',
    ),

    // ---- Extern ----

    extern_block: $ => seq(
      'extern',
      optional(choice($.string_literal, $.raw_string_literal)),
      '{',
      // Current stdlib extern blocks permit function attributes such as
      // `#[runtime_capability(...)]`; keeping attributes inside the block is
      // necessary for ast-grep's dialect to parse the generated FFI surface.
      repeat(seq(repeat($.attribute), $.extern_function)),
      '}',
    ),

    extern_function: $ => seq(
      'fn',
      field('name', $.identifier),
      '(',
      optional(alias($._extern_parameters, $.parameters)),
      ')',
      optional(alias($._extern_return_type, $.return_type)),
      ';',
    ),

    // Only a fixed list may end in a comma. A variadic marker must follow
    // at least one typed parameter and end the list.
    _extern_parameters: $ => seq(
      sep1(alias($._typed_parameter, $.parameter), ','),
      optional(seq(',', optional('...'))),
    ),

    _extern_return_type: $ => seq('->', $._type),

    // ---- Types ----

    machine_type_parameters: $ => seq('<', choice(
      sep1($.const_parameter, ','),
      seq(sep1($.type_parameter, ','), optional(seq(',', sep1($.const_parameter, ',')))),
    ), '>'),

    const_parameter: $ => seq('const', field('name', $.identifier), ':', 'usize', optional(seq('=', $.integer_literal))),

    type_parameters: $ => seq('<', sep1($.type_parameter, ','), '>'),

    type_parameter: $ => seq($.identifier, optional(seq(':', $.trait_bounds))),

    type_arguments: $ => seq('<', sep1($._type_argument, ','), '>'),

    // A type argument is a type, or an associated-type binding `Ident = Type`
    // (e.g. `Iterator<Item = A>`). The binding form is accepted by the real
    // parser's parse_trait_bound_args (hew-parser/src/parser.rs) for trait
    // bounds; allowing it in any type-arg list is harmlessly permissive.
    _type_argument: $ => choice(
      $._type,
      $.integer_literal,
      $.associated_type_binding,
    ),

    associated_type_binding: $ => seq(
      field('name', $.identifier),
      '=',
      field('type', $._type),
    ),

    trait_bounds: $ => sep1($.trait_bound, '+'),

    // A trait is named by a bare or module-qualified path: `Show`, `alpha.Show`.
    trait_bound: $ => seq(
      $.identifier,
      repeat(seq('.', $.identifier)),
      optional($.type_arguments),
    ),

    where_clause: $ => seq(
      'where',
      sep1($.where_predicate, ','),
      optional(','),
    ),

    where_predicate: $ => seq($._type, ':', $.trait_bounds),

    _type: $ => choice(
      $.primitive_type,
      $.identifier,
      $.generic_type,
      $.scoped_type,
      $.associated_type_projection,
      $.tuple_type,
      $.array_type,
      $.slice_type,
      $.function_type,
      $.actor_type,
      $.pointer_type,
      $.borrow_type,
      $.trait_object_type,
      $.unit_type,
    ),

    // @sync:primitive_types
    primitive_type: $ => choice(
      'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'isize', 'usize',
      'f32', 'f64', 'bool', 'char', 'string', 'bytes', 'duration', 'instant',
      'timestamp',
    ),

    generic_type: $ => prec(1, seq($.identifier, $.type_arguments)),

    // Qualified type name: `mod.Type` or `a.b.C`, with an optional trailing
    // type-arg list (e.g. `mod.Worker<T>`). Dotted paths are used throughout
    // the current surface for cross-module types (`net.NetError`, `fs.IoError`).
    // A module can share a primitive spelling, as in `string.NumberError`.
    scoped_type: $ => seq(
      choice($.identifier, alias($.primitive_type, $.identifier)),
      repeat1(seq('.', $.identifier)),
      optional($.type_arguments),
    ),

    associated_type_projection: $ => seq('<', $._type, 'as', $.trait_bound, '>', '.', $.identifier),

    tuple_type: $ => seq('(', sep1($._type, ','), ')'),

    unit_type: $ => seq('(', ')'),

    array_type: $ => seq('[', $._type, ';', $.integer_literal, ']'),

    slice_type: $ => seq('[', $._type, ']'),

    function_type: $ => prec(1, seq(
      'fn', optional($.callable_capabilities),
      optional($.type_parameters),
      '(', optional(sep1(choice($._type, seq('consume', $._type), alias('consume', $.identifier)), ',')), ')', optional($.return_type),
    )),

    // actor(M) [-> R] — the type of an anonymous actor handle
    // (hew-parser/src/parser/types.rs, `Token::Actor` in the type parser); a named actor's
    // handle is spelled by the actor's own name.
    actor_type: $ => prec(1, seq(
      'actor', '(', optional(sep1($._type, ',')), ')', optional($.return_type),
    )),

    // Bracketed callable qualifiers (hew-parser/src/parser/types.rs
    // `parse_callable_qualifiers`): `var` or `once` (call mode, at most one),
    // `clone`, `send`, and `suspends` or `nowait`, comma-separated in any
    // order, e.g. `fn[once, suspends](i64) -> i64` or `fn[send, nowait]()`.
    // Only `var` is reserved elsewhere.
    // @sync:callable_qualifiers
    callable_capabilities: $ => seq('[', sep1(choice('var', 'clone', 'nowait', 'once', 'send', 'suspends'), ','), ']'),

    // *const T / *mut T — raw pointer types. Real but FFI/unsafe-scoped; *var T is legacy and rejected.
    pointer_type: $ => seq('*', choice('const', 'mut'), $._type),

    // &T — immutable non-owning borrow marker (hew-parser/src/parser.rs:5126,
    // Token::Ampersand → TypeExpr::Borrow). `&mut T` / `&var T` are rejected.
    borrow_type: $ => seq('&', $._type),

    trait_object_type: $ => seq('dyn', choice(
      $.trait_bound,
      seq('(', $.trait_bounds, ')'),
    )),

    // ---- Statements ----

    block: $ => seq('{', repeat($._statement), optional(alias($._tail_expression, $.expression_statement)), '}'),

    _tail_expression: $ => $.expression,

    _statement: $ => choice(
      // A stray `;` after a statement is accepted by the compiler with an
      // "unnecessary semicolon" warning (hew-parser statements.rs), so
      // `defer { … };` and `};` stay ERROR-free here.
      $.empty_statement,
      $.let_statement,
      $.var_statement,
      $.assignment_statement,
      $.defer_statement,
      $.emit_statement,

      $.for_statement,
      $.while_statement,
      $.loop_statement,
      $.break_statement,
      $.continue_statement,
      $.expression_statement,
      $.if_statement,
      $.match_statement,
      $.block_statement,
      $.block_like_statement,
    ),

    let_statement: $ => seq(
      'let',
      field('pattern', $.pattern),
      // `let r? = expr;` was removed from the compiler (statements.rs refuses it
      // with a hint); only `let r = expr?;` remains.
      optional(seq(':', field('type', $._type))),
      optional(seq('=', field('value', choice($.expression, $.block)))),
      // let-else: `let Pat = expr else { <diverging block> };`
      // (hew-parser statements.rs:312-341).
      optional(seq('else', field('else', $.block))),
      ';',
    ),

    var_statement: $ => seq(
      'var',
      field('name', $.identifier),
      choice(
        seq(':', field('type', $._type), optional(seq('=', field('value', $.expression)))),
        seq('=', field('value', $.expression)),
      ),
      ';',
    ),

    assignment_statement: $ => seq(
      field('left', $.expression),
      // @sync:assignment_operators
      field('operator', choice('=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=')),
      field('right', $.expression),
      ';',
    ),

    _match_arm_head: $ => seq(
      field('pattern', $.pattern),
      // The compiler accepts a block-valued, including diverging, match guard.
      optional(seq('if', field('guard', choice($.expression, $.block)))),
      '=>',
    ),

    match_arm: $ => prec(3, seq(
      $._match_arm_head,
      field('value', choice(seq($._block_arm_value, optional(',')), seq($.expression, ','))),
    )),

    _match_final_arm: $ => prec(3, seq($._match_arm_head, field('value', $.expression))),

    // Match and select share the compiler's source-token classification:
    // brace-bodied arms may add one comma, while expression arms need it
    // before the next arm.
    _block_arm_value: $ => choice(
      $.block,
      $.if_expression,
      $.match_expression,
      $.scope_expression,
      $.with_expression,
      $.unsafe_expression,
      $.select_expression,
      prec(PREC.TASK, seq('fork', $.block)),
    ),



    break_statement: $ => prec.right(seq('break', optional($.label), optional(';'))),

    continue_statement: $ => prec.right(seq('continue', optional($.label), optional(';'))),

    // `return [expr]` is an expression (Never-typed) in Hew, not a statement:
    // it is valid in tail position without `;` and inside larger expressions
    // (`b || return 0`, `g(if c { 1 } else { return 0 })`). See hew commit
    // 480456ec5 (return-as-expression) and hew-parser expressions.rs:1125-1150.
    // Statement position is handled by `expression_statement`; a tail omits `;`.
    return_expression: $ => prec.right(seq('return', optional($.expression))),

    // `return error <expr>` returns the failure of a `fails E` function. After
    // `return`, `error` begins a failure return unless an operator, call, index,
    // `?`, `as` or terminator follows, in which case it stays an ordinary
    // binding (hew-parser core.rs eat_error_return_marker). The grammar cannot see
    // whitespace, so an attached `return error.f()` or `return error(x)` also
    // reads as a failure return; the compiler refuses the attached forms.
    return_error_expression: $ => prec.dynamic(1, prec.right(seq('return', 'error', choice($.expression, $.block)))),

    // Deferred cleanup may be an expression statement or a scoped block.
    // `defer <expr>;` or `defer { … }` — a block body needs no `;`
    // (hew-parser statements.rs `Token::Defer`).
    defer_statement: $ => seq('defer', optional('err'), choice(seq($.expression, ';'), $.block)),

    // emit EventName { field: value, … } ;  — Mealy output inside a transition body
    emit_statement: $ => seq(
      'emit',
      field('event', $.identifier),
      optional(seq('{', optional(seq(sep1($.field_initializer, ','), optional(','))), '}')),
      ';',
    ),

    // Ordinary expressions omit their semicolon only at the end of a block.
    expression_statement: $ => seq($.expression, ';'),

    empty_statement: $ => ';',

    // A block-like form at the start of a statement ends the statement at its
    // `}` (HEW-SPEC-2026 §12.2): a `.Ok(x)` on the next line is a new
    // expression, never a method call on the block. The dynamic precedence
    // makes the statement reading win over the operand reading.
    if_statement: $ => prec.dynamic(1, $.if_expression),
    match_statement: $ => prec.dynamic(1, $.match_expression),
    block_like_statement: $ => prec.dynamic(1, choice(
      $.unsafe_expression,
      $.scope_expression,
      $.with_expression,
      $.select_expression,
      alias(prec(PREC.TASK, seq('fork', $.block)), $.fork_expression),
      $.gen_block_expression,
    )),

    // A block used in statement position may carry a trailing `;`
    // (examples/test_block.hew, examples/lambda_actors.hew).
    block_statement: $ => $.block,

    label: $ => /@[a-zA-Z_][a-zA-Z0-9_]*/,

    // ---- Expressions ----

    expression: $ => choice(
      $._callable_expression,
      $.spawn_expression,
      $.unary_expression,
      $.binary_expression,
      $.await_expression,
      $.clone_expression,
      $.lambda,
      $.fork_expression,
      $.handle_expression,
      $.yield_expression,
      $.return_expression,
      $.return_error_expression,
    ),

    // Postfix calls bind inside prefix and infix operands. In particular,
    // `return spawn Worker()` cannot become a call on `return spawn Worker`.
    // A bare spawn ends after its actor and optional brace-delimited keys.
    _callable_expression: $ => choice(
      $.identifier,
      $.self,
      $._literal,
      $.interpolated_string,
      $.call_expression,
      $.macro_invocation,
      $.method_call_expression,
      $.field_expression,
      $.index_expression,
      $.try_expression,
      $.cast_expression,
      $.struct_init,
      $.generic_struct_init,
      $.contextual_variant_expression,
      $.contextual_variant_record_init,
      $.generic_apply_expression,
      $.array_expression,
      $.array_repeat,
      $.map_literal,
      $.tuple_expression,
      $.unit_expression,
      $.parenthesized_expression,
      $.if_expression,
      $.match_expression,
      $.actor_expression,
      $.select_expression,
      $.scope_expression,
      $.with_expression,
      alias('error', $.identifier),
      $.gen_block_expression,
      $.qualified_expression,
      $.generic_call_expression,
      $.bare_generic_call_expression,
      $.byte_array_expression,
      $.unsafe_expression,
    ),

    // @sync:supervisor_strategies
    // Real lexer keywords (hew-lexer lex:189-195); used as the value of the
    // `strategy:` field in a supervisor declaration body.
    supervisor_strategy_value: $ => choice(
      'one_for_one', 'one_for_all', 'rest_for_one',
    ),

    unary_expression: $ => prec(PREC.UNARY, seq(
      field('operator', choice('!', '-', '~')),
      field('operand', $.expression),
    )),

    // The right operand may be a block (`text + { text = other; ":tail" }`):
    // the real parser treats a block as an ordinary primary expression.
    binary_expression: $ => choice(
      prec.right(PREC.COALESCE, seq($.expression, '??', $._binary_operand)),
      prec.left(PREC.OR, seq($.expression, '||', $._binary_operand)),
      prec.left(PREC.BIT_OR, seq($.expression, '|', $._binary_operand)),
      prec.left(PREC.BIT_XOR, seq($.expression, '^', $._binary_operand)),
      prec.left(PREC.AND, seq($.expression, '&&', $._binary_operand)),
      prec.left(PREC.BIT_AND, seq($.expression, '&', $._binary_operand)),
      prec.left(PREC.EQ, seq($.expression, choice('==', '!=', 'is'), $._binary_operand)),
      prec.left(PREC.REL, seq($.expression, choice('<', '<=', '>', '>='), $._binary_operand)),
      prec.right(PREC.RANGE, seq($.expression, choice('..', '..='), $._binary_operand)),
      prec.left(PREC.SHIFT, seq($.expression, choice('<<', '>>'), $._binary_operand)),
      // '+' also concatenates strings; '&+'/'&-' are two's-complement wrapping
      // forms (grammar.ebnf:233, Hew.g4:658).
      prec.left(PREC.ADD, seq($.expression, choice('+', '-', '&+', '&-'), $._binary_operand)),
      // '&*' is two's-complement wrapping multiply (grammar.ebnf:234, Hew.g4:663).
      prec.left(PREC.MUL, seq($.expression, choice('*', '/', '%', '&*'), $._binary_operand)),
    ),

    _binary_operand: $ => choice($.expression, $.block),

    // Left associativity keeps postfix calls composable after a completed
    // field/call chain (`value.slice(...).to_lower()`).
    call_expression: $ => prec.left(PREC.FIELD + 1, seq(
      field('function', alias($._callable_expression, $.expression)),
      '(',
      optional(sep1($.call_argument, ',')),
      optional(','),
      ')',
    )),

    macro_invocation: $ => prec(PREC.POSTFIX, seq(
      field('name', choice($.identifier, $.path_expression)), '!',
      field('arguments', alias($.macro_pattern, $.token_tree)),
    )),

    // A member call must remain a single postfix expression even where `(`
    // could begin the following match pattern. Its function is structurally a
    // field expression, so this does not overlap plain calls or grouping.
    method_call_expression: $ => prec.dynamic(2, prec.left(PREC.FIELD + 2, seq(
      field('object', $._member_object),
      '.',
      field('method', $.identifier),
      '(',
      optional(sep1($.call_argument, ',')),
      optional(','),
      ')',
    ))),

    _member_object: $ => choice(
      $.identifier,
      $.self,
      $._literal,
      $.parenthesized_expression,
      $.qualified_expression,
      $.call_expression,
      $.field_expression,
      $.index_expression,
      $.method_call_expression,
      $.generic_apply_expression,
    ),

    // Dotted path expression `path.name`. It composes with calls and the generic
    // call form below while keeping path-headed struct inits separate.
    qualified_expression: $ => prec.left(PREC.POSTFIX, seq(
      field('path', $.expression),
      '.',
      field('name', $.identifier),
    )),

    // Generic call `path.method<Type, …>(args)`. Restrict the callee to a dotted
    // path so `a < b` stays unambiguously a comparison. Dynamic precedence commits
    // the `<` to type arguments when a closing `>` and call opener follow.
    generic_call_expression: $ => prec.dynamic(1, prec(PREC.POSTFIX, seq(
      field('function', $.qualified_expression),
      $.type_arguments,
      '(',
      optional(sep1($.call_argument, ',')),
      optional(','),
      ')',
    ))),

    // The compiler accepts a type application before later postfixes, so
    // `Vec<i64>.new()` is distinct from a generic call such as `f<i64>()`.
    generic_apply_expression: $ => prec.dynamic(-1, prec(PREC.POSTFIX, seq(
      field('target', choice($.identifier, $.qualified_expression)),
      token.immediate('<'),
      sep1($._type, ','),
      '>',
    ))),

    // A bare generic call is lexically ambiguous with comparison. Current
    // accepted source spells its type-argument opener adjacent to the callee,
    // which is also the compiler's canonical formatter output. Requiring that
    // adjacency keeps `i < n` and `a < b` unambiguously binary expressions.
    bare_generic_call_expression: $ => prec(PREC.POSTFIX, seq(
      field('function', $.identifier),
      token.immediate('<'),
      sep1($._type, ','),
      '>',
      '(',
      optional(sep1($.call_argument, ',')),
      optional(','),
      ')',
    )),

    // A block is an ordinary argument expression to the real parser
    // (`f({ side_effect(); value })`); it is admitted here rather than in the
    // general expression set so a statement-level `{` still opens a block
    // statement.
    call_argument: $ => choice(
      seq(field('name', $.identifier), ':', field('value', choice($.expression, $.block, $.range_argument))),
      $.expression,
      $.block,
      $.range_argument,
    ),

    // Closed ranges remain ordinary binary expressions. Open bounds are
    // accepted as arguments; an inclusive range still requires its end.
    range_argument: $ => choice(
      seq('..', optional(field('end', $.expression))),
      seq('..=', field('end', $.expression)),
      seq(field('start', $.expression), '..'),
    ),

    field_expression: $ => prec(PREC.FIELD, seq(
      field('object', $.expression),
      choice('.', '?.'),
      field('field', choice($.identifier, $.integer_literal)),
    )),

    index_expression: $ => prec(PREC.POSTFIX, seq(
      field('object', $.expression),
      '[',
      // Indexing and range slicing share the postfix brackets. Both range
      // endpoints are optional (`[..]`, `[..end]`, `[start..]`).
      choice(
        field('index', $.expression),
        seq(optional(field('start', $.expression)), choice('..', '..='), optional(field('end', $.expression))),
      ),
      ']',
    )),

    try_expression: $ => prec(PREC.TRY, seq(
      $.expression,
      '?',
    )),

    cast_expression: $ => prec.left(PREC.CAST, seq(
      field('value', $.expression),
      'as',
      field('type', $._type),
    )),

    await_expression: $ => prec(PREC.TASK, seq(
      'await',
      choice($.expression, $.block),
    )),

    // `clone <operand>` prefix duplication (grammar.ebnf:242-248). Contextual:
    // `clone` is only a prefix when an operand follows; `x.clone()`, `fn clone()`,
    // and `clone(args)` keep `clone` as an ordinary identifier (tree-sitter keyword
    // extraction via word:$.identifier preserves identifier use elsewhere).
    clone_expression: $ => prec(PREC.UNARY, seq(
      'clone',
      $.expression,
    )),

    struct_init: $ => prec.dynamic(1, seq(
      field('name', choice($.identifier, $.path_expression)),
      '{',
      optional(seq(sep1($.field_initializer, ','), optional(','))),
      '}',
    )),

    // As with a bare generic call, adjacency of `<` distinguishes a generic
    // constructor from comparison while preserving `i < n`.
    generic_struct_init: $ => prec.dynamic(2, seq(
      field('name', choice($.identifier, $.path_expression)),
      token.immediate('<'),
      sep1($._type, ','),
      '>',
      '{',
      optional(seq(sep1($.field_initializer, ','), optional(','))),
      '}',
    )),

    // Expected-type contextual enum constructors are valid expressions in all
    // three payload forms: `.None`, `.Some(value)`, and `.Ready { value }`.
    contextual_variant_expression: $ => prec(PREC.POSTFIX, seq(
      '.',
      field('name', $.identifier),
    )),

    contextual_variant_record_init: $ => prec.dynamic(2, seq(
      '.',
      field('name', $.identifier),
      '{',
      optional(seq(sep1($.field_initializer, ','), optional(','))),
      '}',
    )),

    field_initializer: $ => choice(
      $._written_field_initializer,
      $._shorthand_field_initializer,
    ),

    // `error` lexes as a keyword where a statement could start (`return
    // error`, bare `error` expression); alias it so `{ error: v }` and
    // `{ error }` still read as field initializers.
    _written_field_initializer: $ => choice(
      seq(field('name', choice($.identifier, alias('error', $.identifier))), ':', field('value', $.expression)),
      seq('..', field('spread', $.expression)),
    ),

    // Shorthand `name` stands for `name: name`.
    _shorthand_field_initializer: $ => field('name', choice($.identifier, alias('error', $.identifier))),

    array_expression: $ => seq(
      '[',
      optional(seq(sep1($._array_element, ','), optional(','))),
      ']',
    ),

    _array_element: $ => choice($.expression, seq('..', field('spread', $.expression))),

    // Byte array literal `bytes[0x41, 0x42]` (grammar.ebnf:260
    //   Primary `"bytes" "[" ExprList? "]"`). The opener is a single merged
    //   `bytes[` token (not a bare `bytes` keyword) so the lexeme reserved is
    //   `bytes[`, never bare `bytes`; this keeps `bytes` usable as a value path
    //   (`bytes.new()`, 35× in std) and as the `bytes` primitive type. Requires
    //   `[` adjacent to `bytes`, which is the only literal form (0 spaced uses).
    // The compiler also accepts ordinary whitespace between the keyword and
    // opener.  Keep the opener merged so bare `bytes` remains usable as a path
    // or primitive type; splitting it into `bytes`, `[` would reserve every
    // `bytes.new()` expression as the start of this literal.
    byte_array_expression: $ => seq(
      token(choice(seq('bytes', '['), /bytes[ \t\r\n]+\[/)),
      optional(seq(sep1($.expression, ','), optional(','))),
      ']',
    ),

    array_repeat: $ => seq('[', $.expression, ';', $.expression, ']'),

    map_literal: $ => seq(
      '{',
      optional(seq(sep1($.map_entry, ','), optional(','))),
      '}',
    ),

    map_entry: $ => seq(
      field('key', $.expression),
      ':',
      field('value', $.expression),
    ),

    tuple_expression: $ => seq('(', $.expression, ',', sep1($.expression, ','), optional(','), ')'),

    parenthesized_expression: $ => seq('(', $.expression, ')'),

    // Unit value `()` — the empty tuple expression (hew-parser/src/parser.rs
    // parse_primary: `( )` → Expr::Tuple(Vec::new())). Distinct from the unit
    // *type* `()` which appears only in type position.
    unit_expression: $ => seq('(', ')'),

    _condition: $ => choice($.expression, $.block, $.let_condition, $.condition_chain),

    let_condition: $ => prec(PREC.AND + 1, seq('let', field('pattern', $.pattern), '=', field('value', $.expression))),

    condition_chain: $ => prec.left(PREC.AND + 1, seq(
      choice($.let_condition, $.expression, $.block),
      repeat1(prec.left(PREC.AND + 1, seq('&&', choice($.let_condition, $.expression, $.block)))),
    )),

    if_expression: $ => prec.right(seq(
      'if', field('condition', $._condition),
      field('consequence', $.block),
      optional(field('alternative', $.else_clause)),
    )),

    else_clause: $ => seq('else', choice($.if_expression, $.block)),

    match_expression: $ => seq(
      'match',
      field('value', choice($.expression, $.block)),
      '{',
      repeat($.match_arm),
      optional(alias($._match_final_arm, $.match_arm)),
      '}',
    ),

    // Closures are PIPE-style (spec grammar.ebnf:288-295):
    //   Lambda = "move"? "|" LambdaParams? "|" Expr
    //          | "move"? "||" Expr
    //          | "move"? "|" TypeParams? LambdaParams? "|" RetType Block ;
    // The paren-arrow `(params) => body` form was removed in v0.5
    // (compiler emits E_CLOSURE_PIPE_SYNTAX). An empty parameter list is the
    // single `||` token because the lexer fuses adjacent pipes; the bracketed
    // form `|params|` uses two distinct `|` tokens. A return type forces a
    // braced body (hew-parser/src/parser.rs:7691 parse_pipe_lambda).
    lambda: $ => prec.right(2, seq(
      optional('move'),
      field('parameters', choice(
        '||',
        seq('|', optional($.type_parameters), optional(sep1($.lambda_parameter, ',')), '|'),
      )),
      choice(
        seq($.return_type, field('body', $.block)),
        field('body', $.block),
        field('body', $.expression),
      ),
    )),

    lambda_parameter: $ => seq(
      optional('consume'),
      field('name', choice($.identifier, alias('consume', $.identifier))),
      optional(seq(':', field('type', $._type))),
    ),

    // Actor literals infer captured state from their bodies, like closures.
    actor_expression: $ => prec(2, seq(
      'actor',
      optional('move'),
      '|',
      optional(sep1($.lambda_parameter, ',')),
      '|',
      optional($.return_type),
      field('body', $.block),
    )),

    spawn_expression: $ => seq(
      'spawn',
      $.actor_spawn,
    ),

    actor_spawn: $ => seq(
      field('actor', $._type),
      optional($.type_arguments),
      optional($.spawn_keys),
    ),

    // Keys of a spawn or supervisor child, keyed like a record literal:
    // `{ key: value, key }`. Braces may be empty, as in `spawn jobs.workers {}`.
    spawn_keys: $ => seq(
      '{',
      optional(seq(sep1($.field_initializer, ','), optional(','))),
      '}',
    ),

    select_expression: $ => seq(
      'select',
      '{',
      repeat($.select_arm),
      optional(alias($._select_final_arm, $.select_arm)),
      '}',
    ),

    // Selection binds the result of an await expression or a timer arm.
    // The source clause is spelled `from`, a contextual identifier rather
    // than a keyword (hew-parser patterns.rs `parse_select_arm`), so `from`
    // stays usable as an ordinary name everywhere else.
    select_arm: $ => prec(3, seq(
      $._select_arm_head,
      field('body', choice(seq($._block_arm_value, optional(',')), seq($.expression, ','))),
    )),

    _select_arm_head: $ => choice(
      seq(field('binding', $.pattern), 'from', field('source', $.expression), '=>'),
      seq('after', field('duration', $.expression), '=>'),
    ),

    // The last expression arm may omit its comma, as in `match`.
    _select_final_arm: $ => prec(3, seq($._select_arm_head, field('body', $.expression))),

    loop_statement: $ => prec(10, seq(
      optional(seq($.label, ':')),
      'loop',
      $.block,
    )),

    for_statement: $ => prec(10, seq(
      optional(seq($.label, ':')),
      'for',
      field('pattern', $.pattern),
      'in',
      field('iterable', choice($.expression, $.block)),
      field('body', $.block),
    )),

    while_statement: $ => prec(10, seq(
      optional(seq($.label, ':')),
      'while',
      field('condition', $._condition),
      field('body', $.block),
    )),

    scope_expression: $ => seq(
      'scope',
      optional(seq('within', field('duration', $.expression))),
      field('body', $.block),
    ),

    // Parentheses separate metadata values, including record literals,
    // from the body of the scope.
    with_expression: $ => seq(
      'with',
      '(', sep1($.meta_binding, ','), optional(','), ')',
      field('body', $.block),
    ),

    meta_binding: $ => seq(
      field('key', choice($.identifier, $.path_expression)),
      ':',
      field('value', $.expression),
    ),

    fork_expression: $ => prec.right(PREC.TASK, seq('fork', choice($.expression, $.block))),

    handle_expression: $ => prec.left(1, seq(
      field('operand', $.expression), 'handle', field('error', $.identifier),
      field('body', $.block),
    )),

    // Gen-block expression `gen { … }` (hew-parser/src/parser.rs:7433
    //   `Token::Gen` immediately followed by `{` → `Expr::GenBlock`). Distinct
    //   from the item-level `gen fn`; the body is an ordinary block whose
    //   statements may include `yield`. Corpus: examples/machine/
    //   reject_gen_in_transition.hew, tests/vertical-slice/accept/gen_block_*.hew.
    gen_block_expression: $ => seq(
      'gen',
      field('body', $.block),
    ),

    // YieldExpr (hew-parser: yield expression, operand optional): "yield" Expr? — the operand is optional, so
    //   bare `yield;` is valid (yields Unit). `prec.right` makes `yield expr`
    //   greedily consume the operand rather than reduce `yield` on its own.
    yield_expression: $ => prec.right(seq('yield', optional($.expression))),

    unsafe_expression: $ => seq('unsafe', $.block),

    // Path expression — N-segment `a.b.C`. Used as a value path, in patterns,
    // and as a struct-init head (`Enum.Variant { .. }`, `mod.Type.Variant { .. }`).
    path_expression: $ => prec.left(seq(
      $.identifier,
      repeat1(seq('.', $.identifier)),
    )),



    // ---- Patterns ----

    pattern: $ => choice(
      '_',
      $.identifier,
      $.path_expression,
      $._literal,
      seq('-', $.integer_literal),
      '()',
      $.tuple_pattern,
      $.struct_pattern,
      $.record_pattern,
      $.variant_pattern,
      $.constructor_pattern,
      $.or_pattern,
      $.range_pattern,
      $.regex_pattern,
    ),

    // A regex arm binds one match object: `re"^(?P<x>a*)$" as m => m.x`
    // (hew-parser patterns.rs; named groups are fields of `m`).
    regex_pattern: $ => seq(
      field('regex', $.regex_literal),
      'as',
      field('binding', $.identifier),
    ),

    // Integer or char range `1..=5`, `'a'..='z'`, `0..10`; both bounds are
    // literals (hew-parser patterns.rs `parse_range_pattern_end`).
    range_pattern: $ => seq(
      field('start', $._range_pattern_bound),
      choice('..', '..='),
      field('end', $._range_pattern_bound),
    ),

    _range_pattern_bound: $ => choice(
      $.integer_literal,
      seq('-', $.integer_literal),
      $.char_literal,
    ),

    tuple_pattern: $ => seq('(', sep1($.pattern, ','), ')'),

    // Shorthand record destructure `{ a, b }` / `{ a: p, b }` with no type name
    // (hew commit 6098d7ef9; hew-parser patterns.rs:190-213). The record type is
    // inferred from the scrutinee.
    record_pattern: $ => seq(
      '{',
      optional($._record_pattern_fields),
      '}',
    ),

    // Leading-dot variant pattern `.Variant`, `.Variant(p, …)`, `.Variant { f: p }`
    // (hew commit 99913e044; hew-parser patterns.rs:67-113). The enum type is left
    // implicit and resolved against the match scrutinee.
    variant_pattern: $ => seq(
      '.',
      field('name', $.identifier),
      optional(choice(
        seq('(', optional(seq(sep1($.pattern, ','), optional(','))), ')'),
        seq('{', optional($._record_pattern_fields), '}'),
      )),
    ),

    struct_pattern: $ => seq(
      field('name', choice($.identifier, $.path_expression)),
      '{',
      optional($._record_pattern_fields),
      '}',
    ),

    // A record-like pattern may end with `..` to ignore all unlisted fields.
    // Keeping rest terminal-only matches the compiler's `Pattern::{Struct,
    // RecordShorthand}` parser and admits nested/rest-only forms through the
    // recursive `pattern_field` production.
    _record_pattern_fields: $ => choice(
      '..',
      seq(sep1($.pattern_field, ','), ',', '..', optional(',')),
      seq(sep1($.pattern_field, ','), optional(',')),
    ),

    pattern_field: $ => seq(
      field('name', $.identifier),
      optional(seq(':', field('pattern', $.pattern))),
    ),

    constructor_pattern: $ => seq(
      field('name', choice($.identifier, $.path_expression)),
      '(',
      optional(sep1($.pattern, ',')),
      ')',
    ),

    or_pattern: $ => prec.left(seq($.pattern, '|', $.pattern)),

    // ---- Literals ----

    _literal: $ => choice(
      $.duration_literal,
      $.integer_literal,
      $.float_literal,
      $.string_literal,
      $.raw_string_literal,
      $.byte_string_literal,
      $.char_literal,
      $.regex_literal,
      $.boolean_literal,
      $.none_literal,
    ),

    // The active interpolation suite exercises integer-width spellings (for
    // example `f"{255u8}"`). Treat each as one literal token so highlighting
    // and ast-grep preserve the expression boundary instead of showing a
    // literal followed by an identifier.
    integer_literal: $ => token(choice(
      /0[xX][0-9a-fA-F][0-9a-fA-F_]*(i8|i16|i32|i64|isize|u8|u16|u32|u64|usize)?/,
      /0[bB][01][01_]*(i8|i16|i32|i64|isize|u8|u16|u32|u64|usize)?/,
      /0[oO][0-7][0-7_]*(i8|i16|i32|i64|isize|u8|u16|u32|u64|usize)?/,
      /[0-9][0-9_]*(i8|i16|i32|i64|isize|u8|u16|u32|u64|usize)?/,
    )),

    float_literal: $ => token(
      /[0-9][0-9_]*\.[0-9][0-9_]*([eE][+-]?[0-9][0-9_]*)?/,
    ),

    string_literal: $ => seq(
      '"',
      repeat(choice(
        $.string_content,
        $.escape_sequence,
      )),
      '"',
    ),

    string_content: $ => token.immediate(prec(1, /[^"\\]+/)),

    // Escapes mirror the real lexer, which accepts `\` + any char (hew-lexer
    // regex `\\.` and the interpolated-string scanner's `\\` => skip-2). The
    // `\u{..}` and `\xHH` branches are split out so they form one token (and so
    // an `\u{..}` inside an f-string is not mistaken for an interpolation); the
    // `/./` fallback covers `\n \r \t \\ \" \' \0 \{ \}` and any other escape.
    escape_sequence: $ => token.immediate(seq(
      '\\',
      choice(
        /u\{[0-9a-fA-F]{1,6}\}/,
        /x[0-9a-fA-F]{2}/,
        /./,
      ),
    )),

    interpolated_string: $ => seq(
      $.fstring_start,
      repeat(choice(
        alias($.interpolated_string_content, $.string_content),
        $.escape_sequence,
        $.interpolation,
      )),
      '"',
    ),

    fstring_start: $ => token(prec(2, /f"/)),

    // Exclude `\` (as well as `"` and `{`) so escape sequences like `\"` are
    // not swallowed into content — this is what lets escapes resume correctly
    // after an interpolation closes (spec grammar.ebnf:385-386, InterpPart).
    interpolated_string_content: $ => token.immediate(prec(1, /[^"\\{]+/)),

    // `{expr:?}` requests explicit structural/debug rendering (StringPart::
    // StructuralExpr, hew-parser parser/mod.rs:547-552 — a literal `:?`
    // suffix stripped from the trimmed sub-expression text, not a general
    // format-spec mini-language).
    interpolation: $ => seq(
      token.immediate('{'),
      $.expression,
      optional(seq(':', '?')),
      '}',
    ),

    raw_string_literal: $ => token(seq(
      'r"',
      /[^"]*/,
      '"',
    )),

    byte_string_literal: $ => token(seq(
      'b"',
      /([^"\\]|\\.)*/,
      '"',
    )),

    // Char literal — ported from the hew-lexer regex (hew-lexer/src/lib.rs:502):
    //   '([^'\\]|\\u\{[0-9a-fA-F]{1,6}\}|\\x[0-9a-fA-F][0-9a-fA-F]|\\.)'
    char_literal: $ => token(/'([^'\\]|\\u\{[0-9a-fA-F]{1,6}\}|\\x[0-9a-fA-F][0-9a-fA-F]|\\.)'/),

    regex_literal: $ => token(seq(
      're"',
      /([^"\\]|\\.)*/,
      '"',
    )),

    // @sync:boolean_literals
    boolean_literal: $ => choice('true', 'false'),

    none_literal: $ => 'None',

    self: $ => 'self',

    // ---- Comments ----

    line_comment: $ => token(seq('//', /[^\n]*/)),

    block_comment: $ => token(seq('/*', /[^*]*\*+([^/*][^*]*\*+)*/, '/')),

    // ---- Identifiers ----

    identifier: $ => /[a-zA-Z_][a-zA-Z0-9_]*/,
  },
});

/**
 * Comma-separated list with at least one element.
 */
function sep1(rule, sep) {
  return seq(rule, repeat(seq(sep, rule)));
}
