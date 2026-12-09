[Company Event: {{topic}} · hop {{hopCount}}/4 · correlation {{correlationId}}]

Producer: {{producer}}

Payload:
```json
{{payloadJson}}
```

Act on this event for your department. If you emit a follow-up event via `blackboard({ action: "event_emit", topic, payload, hopCount: {{nextHop}}, correlationId: "{{correlationId}}" })`, pass `hopCount: {{nextHop}}` and `correlationId: "{{correlationId}}"`.
