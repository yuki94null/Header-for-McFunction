function optionalField(name, type) {
    return { name: { text: name }, resolved: { ...type, optional: true } };
}

function createItemStack(customDataType = { name: 'compound' }, display = 'item_stack') {
    const componentFields = [
        optionalField('minecraft:damage', { name: 'int', minimum: 0 }),
        optionalField('minecraft:custom_data', customDataType)
    ];
    const fields = [
        { name: { text: 'id' }, resolved: { name: 'resource<item>', nbt: 'string', category: 'item' } },
        optionalField('count', { name: 'int', minimum: 1 }),
        optionalField('components', {
            name: 'item components', componentMap: true,
            fields: new Map(componentFields.map(field => [field.name.text, field]))
        })
    ];
    return { name: display, fields: new Map(fields.map(field => [field.name.text, field])) };
}

const itemStack = createItemStack();

module.exports = { itemStack, createItemStack };
