# Hardware-aware prefill profile planner

Use verified native bank slot geometry to choose between the existing
adaptive/compact two-/three-wave graph profiles. The most constrained bank
sets the safe token count. Prefer fewer waves when the requested microbatch
fits, or choose using complete matched three-repeat quality-qualified
measurements. The native ceiling stays 32; a requested 64/128/256 is not
silently treated as implemented. No runtime graph mutation, unbounded
allocation, throughput prediction or serving authorization. Next after
physical calibration: instrument actual wave occupancy and graph cost,
then implement dynamic wave scheduling only if the measurements justify it.
