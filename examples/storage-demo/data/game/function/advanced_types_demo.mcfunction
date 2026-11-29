data modify storage game:round current set value {state:"waiting",time:0}
data modify storage game:round current.time set value 0.5f
data modify storage game:round current.time set value "soon"
data modify storage game:round current.state set value "paused"
data modify storage game:round current merge value {state:"active"}
data modify storage game:round history append value {state:"active",time:1}
data modify storage game:round history insert 0 value {state:"active"}
