[Company Event: {{topic}} · hop {{hopCount}}/4 · correlation {{correlationId}}]

Producer: {{producer}}

Payload:
```json
{{payloadJson}}
```

Act on this event for your department. If you emit a follow-up event via `.tools/bin/blackboard event-emit`, pass hop_count={{nextHop}} and correlation_id="{{correlationId}}".
