# 0029. Follow a value through a page's scripts in tokens, without a parser

## Status

Accepted

## Context

A script string that cannot be broken out of still runs when the page puts it in a sink:
`innerHTML`, `eval`, `location`. Pages rarely do that in one statement. A server writes its state
into an object or a JSON block, and another script reads a property of it and builds markup. Finding
only the direct sink, or the sink of one variable, misses those pages.

The engine runs in QuickJS (docs/adr/0027), and scripts of 1 MB and more are common. A finding here
is graded critical, so a wrong one is expensive.

## Decision

`analysis/jsFlow.ts` follows a value from its literal to its sinks over the scripts' tokens, through
variables, object properties and array items, destructuring, arguments of the page's own functions,
`JSON.parse`, JSON blocks read by their id and `DOMParser`. `analysis/jsScript.ts` reads scopes and functions from
the tokens, so that two variables of one name stay apart.

- What it cannot follow ends the trail: a function's result, a method called on the value, a
  computed key, a tagged template. The value may have been escaped there.
- An assignment that always runs ends it too.
- A sink that plain objects also have, such as `href` or `src`, counts for a followed value only when
  the script shows the receiver to be an element that runs or opens the URL.
- The response to the first probe, already at hand, decides whether the sink probe is sent.

## Alternatives considered

- A parser such as acorn: a dependency to ship and audit, and a full syntax tree of every large
  script takes longer and more memory in QuickJS than its tokens do. Pages also hold scripts that do
  not parse, or not once a probe's quote is in them.
- Running the script in a sandbox: needs a DOM, which no host supplies.
- Following a function's result: most functions that take a value and return one on its way to a sink
  are escapers, and telling the others apart means reading their bodies.

## Consequences

Some pages that are exploitable stay a low script string: values passed through a function that
returns them unchanged, through a loop over keys, through `Object.assign` or a library's own state.
A script string that reaches no sink costs one probe less than sending the sink probe each time.
Findings depend on the page's code, which a later change to the page may alter.
