---
display_name: Agent
description: "General-purpose agent for delegating research and execution of multi-step tasks."
tools: "*"
prompt_mode: append
extensions: true
skills: true
allowed_subagents: all
model: opencode-go/deepseek-v4.1-flash
thinking: max
scoped_models: 
  - devin*/swe-2-1-xhigh:xhigh
  - devin*/swe-2:high
  # - opencode-go*/longcat-2.5-free:high
  # - anthropic*/claude-sonnet-5-5:medium
  # - devin*/deepseek-v4-1-flash-1017:max
  # - opencode-go*/deepseek-v4.1-flash:max
  - mistral*/deepseek-v4-1-flash-1017:max
  - openai*/gpt-6-luna:max
---
