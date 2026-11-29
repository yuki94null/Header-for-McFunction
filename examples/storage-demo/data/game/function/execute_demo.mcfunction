execute as @e[type=marker,tag=game.player] run data get entity @s data.hp
execute as @e[type=marker,tag=game.player] at @s run data get entity @s data.money
execute as @e[type=marker,tag=game.player] run data modify entity @s data.hp set value "full"
execute as @e[tag=game.player] run data modify entity @s data.hp set value "unknown"
execute as @e[type=marker,tag=game.player] at @p unless entity @s[tag=ignore] run data get entity @s data.money
execute if entity @s[type=marker,tag=game.player] run data modify entity @s data.hp set value "full"
