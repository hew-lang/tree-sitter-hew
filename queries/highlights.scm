; highlights.scm — Hew syntax highlighting queries for tree-sitter

; ---- Keywords ----
[
  "fn" "let" "var" "const" "mut" "pub" "return" "if" "else" "match" "for" "while"
  "loop" "break" "continue" "in" "spawn" "await" "select"
  "import" "extern" "gen" "yield" "scope" "move" "fork"
  "type" "where" "dyn" "unsafe" "defer" "macro"
  "init" "child" "children" "restart" "wired_to"
  "package" "after"
  "reserved" "optional" "deprecated" "default"
] @keyword

(select_arm "from" @keyword)
(with_expression "with" @keyword.control)
(mailbox_declaration "unbounded" @constant.builtin)
(mailbox_field ["capacity" "waiters" "overflow" "fallback"] @keyword)

; `clone <operand>` — the eager copy-on-write cost operation (a contextual
; prefix operator, not a reserved word). The grammar only builds a
; `clone_expression` when `clone` is in prefix position, so colouring the
; anonymous token here never touches `x.clone()`, `fn clone()`, or `clone(args)`,
; where `clone` stays an ordinary identifier.
(clone_expression "clone" @keyword.operator)
(callable_capabilities ["var" "clone" "nowait" "once" "send" "suspends"] @keyword)
(trait_method_effect "suspends" @keyword)
(failure_return "fails" @keyword)
(return_error_expression "error" @keyword)
(defer_statement "err" @keyword)
(child_clause ["count" "max" "stop" "backoff"] @keyword)
(wire_attribute ["repeated" "since"] @keyword)
(supervisor_field "backoff" @keyword)

"receive" @keyword

; Contextual words are coloured only where the grammar builds the node, so
; `consume` as a parameter or receiver modifier never touches the same
; spelling used as an ordinary identifier.
(self_parameter "consume" @keyword)
(parameter "consume" @keyword)
(function_type "consume" @keyword)
(lambda_parameter "consume" @keyword)

"indirect" @keyword

"as" @keyword

[
  "enum" "trait" "impl" "actor" "supervisor" "machine"
] @keyword.type

[
  "state" "on" "when"
  "events" "emits" "reenter" "entry" "exit" "emit" "initial"
  "mailbox" "strategy" "intensity" "within"
] @keyword

(machine_state "final" @keyword)
(machine_parallel_state "parallel" @keyword)
(machine_region "region" @keyword)
(machine_transition ["history" "completion" "always"] @keyword)

[
  "block" "drop_new" "drop_old" "fail" "coalesce"
] @constant.builtin

[
  "permanent" "transient" "temporary"
] @constant.builtin

; ---- Attributes ----
(attribute "#" @punctuation.special)
(attribute "[" @punctuation.special)
(attribute "]" @punctuation.special)
(attribute name: (identifier) @attribute)

(macro_declaration name: (identifier) @function.macro)
(macro_rule category: ["expr" "items"] @keyword)
(macro_function_capture ["fn" "method" "fails"] @keyword)
(macro_variable (identifier) @variable.parameter)
"$" @punctuation.special

; ---- Literals ----
(integer_literal) @number
(float_literal) @number.float
(duration_literal) @number

(string_literal) @string
(raw_string_literal) @string
(byte_string_literal) @string
(regex_literal) @string.regexp
(interpolated_string) @string
(fstring_start) @string.special
(string_content) @string
(escape_sequence) @string.escape

(boolean_literal) @boolean
(none_literal) @constant.builtin

; ---- Comments ----
(line_comment) @comment
(block_comment) @comment

; Retired path separators, glob imports, and turbofish forms recover as parser
; errors. The compiler owns their diagnostic codes; this grammar highlights the
; error nodes it produces.
(ERROR) @error

; ---- Types ----
(primitive_type) @type.builtin

(type_parameters "<" @punctuation.bracket)
(type_parameters ">" @punctuation.bracket)
(type_parameter (identifier) @type)
(machine_type_parameters "<" @punctuation.bracket)
(machine_type_parameters ">" @punctuation.bracket)
(const_parameter name: (identifier) @constant)
(associated_type_projection (identifier) @type)

; ---- Functions ----
(function_declaration
  name: (identifier) @function)

(extern_function
  name: (identifier) @function)

(gen_function_declaration
  name: (identifier) @function)

(trait_function_signature
  name: (identifier) @function)

(receive_function
  name: (identifier) @function.method)

(receive_signature
  name: (identifier) @function.method)

(receive_gen_function
  name: (identifier) @function.method)

; Function calls: foo(x)
(call_expression
  function: (expression (identifier) @function.call))

; Method calls: obj.method(x) — parsed as call(field_expr)
(call_expression
  function: (expression
    (field_expression
      field: (identifier) @function.method.call)))

; Named arguments in calls
(call_argument
  name: (identifier) @property)

; ---- Variables & Parameters ----
(parameter
  name: (identifier) @variable.parameter)

(lambda_parameter
  name: (identifier) @variable.parameter)

(self) @variable.builtin

(macro_invocation name: (identifier) @function.macro)
(macro_invocation name: (path_expression (identifier) @function.macro))

(field_expression
  field: (identifier) @property)

(struct_field
  visibility: (field_visibility) @keyword)

(struct_field
  name: (identifier) @property)

(actor_field
  name: (identifier) @property)

; ---- Declarations ----
(struct_declaration
  name: (identifier) @type)

(enum_declaration
  name: (identifier) @type)

(trait_declaration
  name: (identifier) @type)

(impl_declaration
  type: (identifier) @type)

(impl_declaration
  self_type: (identifier) @type)

(interface_declaration
  "interface" @keyword.type
  name: (identifier) @type)

(actor_declaration
  name: (identifier) @type)

(supervisor_declaration
  name: (identifier) @type)

(machine_declaration
  name: (identifier) @type)

(machine_state
  name: (identifier) @constant)

(machine_event_decl
  name: (identifier) @constant)

(machine_transition
  event: (identifier) @constant)

(emit_statement
  event: (identifier) @constant)

(map_entry
  key: (expression) @property)

(type_alias
  name: (identifier) @type)

(tuple_type_declaration
  name: (identifier) @type)

; Supervisor strategy enum values (real lexer keywords; hew-lexer lex:189-195)
(supervisor_strategy_value) @constant.builtin

(variant
  name: (identifier) @constant)
(variant_tag "@" @punctuation.special)
(variant_tag (integer_literal) @number)

; `.Variant` and `.Variant { .. }` take their enum from the expected type.
(contextual_variant_expression
  name: (identifier) @constant)
(contextual_variant_record_init
  name: (identifier) @constant)

; ---- Struct init ----
(struct_init
  name: (identifier) @type)

(field_initializer
  name: (identifier) @property)

; ---- Paths ----
(path_expression
  (identifier) @type
  (identifier) @property)

(qualified_expression
  name: (identifier) @property)

; ---- Patterns ----
(constructor_pattern
  name: (identifier) @constructor)

(constructor_pattern
  name: (path_expression) @constructor)

; ---- Operators ----
[
  "+" "-" "*" "/" "%" "!" "=" "==" "!=" "<" "<=" ">" ">=" "&&" "||"
  "+=" "-=" "*=" "/=" "%=" ".." "..=" "..." "=>" "->" "?" "?." "??"
  "<<" ">>" "&=" "|=" "^=" "<<=" ">>="
  "&" "|" "^" "~" "is" "&+" "&-" "&*"
] @operator

; ---- Punctuation ----
["(" ")" "[" "]" "{" "}"] @punctuation.bracket

["," ";" ":" "." "@"] @punctuation.delimiter

; ---- Labels ----
(label) @label

; ---- Strings interpolation ----
(interpolation
  "{" @punctuation.special
  "}" @punctuation.special)

; ---- Actor expression (inline actor literal) ----
(actor_expression
  "actor" @keyword.type
  "|" @punctuation.bracket
  "|" @punctuation.bracket)

; ---- Structured concurrency and recovery ----
(fork_expression "fork" @keyword)
(handle_expression "handle" @keyword error: (identifier) @variable.definition)

(regex_pattern binding: (identifier) @variable)
