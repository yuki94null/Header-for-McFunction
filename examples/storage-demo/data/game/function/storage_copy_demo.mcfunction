data modify storage game:copy_output player set from storage game:copy_input player
data modify storage game:copy_output player.hp set from storage game:copy_input hp
data modify storage game:copy_output player.hp set from storage game:copy_input label
data modify storage game:copy_output history append from storage game:copy_input hp
data modify storage game:copy_output history prepend from storage game:copy_input label
data modify storage game:copy_output history insert 0 from storage game:copy_input hp
data modify storage game:copy_output player merge from storage game:copy_patch
data modify storage game:copy_output player merge from storage game:copy_bad_patch
