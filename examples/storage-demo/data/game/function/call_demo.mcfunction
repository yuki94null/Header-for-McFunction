function game:damage {amount:5,target:"Steve"}
function game:damage {amount:"five",target:"Steve"}
function game:damage {amount:5}
function game:damage {amount:5,target:"Steve",extra:1}
execute as @a at @s run function game:damage {amount:"five",target:"Steve"}
execute if entity @a run function game:damage with storage game:damage_queue args
