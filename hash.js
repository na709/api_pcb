const bcrypt = require('bcryptjs');

async function generateHash() {
    const password = "Na@22032005..";
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);
    console.log("Chuỗi hash cần lưu vào DB:", hash);
}

generateHash();