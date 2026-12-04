"""图书信息管理。直接运行进入控制台，从网页导入时复用相同的业务函数。"""

import csv
import os
import tempfile


CSV_FIELDS = ("book_id", "title", "author", "is_borrowed")
DATA_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "books.csv")


class Book:
    def __init__(self, book_id, title, author, is_borrowed=False):
        self.book_id = book_id
        self.title = title
        self.author = author
        self.is_borrowed = is_borrowed

    def show_info(self):
        status = "已借出" if self.is_borrowed else "可借"
        return "{} | {} | {} | {}".format(self.book_id, self.title, self.author, status)

    def borrow(self):
        if self.is_borrowed:
            return False
        self.is_borrowed = True
        return True

    def return_book(self):
        if not self.is_borrowed:
            return False
        self.is_borrowed = False
        return True


def find_book(books, book_id):
    for book in books:
        if book.book_id == book_id:
            return book
    return None


def statistics(books):
    total = len(books)
    borrowed = sum(book.is_borrowed for book in books)
    return {"total": total, "available": total - borrowed, "borrowed": borrowed}


def book_records(books):
    return [
        {
            "book_id": book.book_id,
            "title": book.title,
            "author": book.author,
            "is_borrowed": book.is_borrowed,
        }
        for book in books
    ]


def books_from_records(records):
    return [
        Book(record["book_id"], record["title"], record["author"], record["is_borrowed"])
        for record in records
    ]


def apply_action(books, action, book_id="", title="", author=""):
    """对对象列表执行一次操作，返回操作结果供控制台和网页显示。"""
    if action == "list":
        return {"ok": True, "message": "共 {} 本图书。".format(len(books))}
    if action == "stats":
        counts = statistics(books)
        message = "共 {total} 本，可借 {available} 本，已借出 {borrowed} 本。".format(**counts)
        return {"ok": True, "message": message}

    book_id = book_id.strip()
    if not book_id:
        return {"ok": False, "message": "请输入图书编号。"}

    book = find_book(books, book_id)
    if action == "add":
        if book is not None:
            return {"ok": False, "message": "这个编号已存在。", "book_id": book_id}
        title, author = title.strip(), author.strip()
        if not title or not author:
            return {"ok": False, "message": "书名和作者都需要填写。"}
        books.append(Book(book_id, title, author))
        return {"ok": True, "message": "已新增《{}》。".format(title), "book_id": book_id}

    if book is None:
        return {"ok": False, "message": "找不到编号为 {} 的图书。".format(book_id)}

    if action == "query":
        return {"ok": True, "message": book.show_info(), "book_id": book_id}
    if action == "borrow":
        if book.borrow():
            return {"ok": True, "message": "已借出《{}》。".format(book.title), "book_id": book_id}
        return {"ok": False, "message": "《{}》已借出，不能重复借阅。".format(book.title), "book_id": book_id}
    if action == "return":
        if book.return_book():
            return {"ok": True, "message": "已归还《{}》。".format(book.title), "book_id": book_id}
        return {"ok": False, "message": "《{}》目前可借，无需归还。".format(book.title), "book_id": book_id}
    if action == "delete":
        if book.is_borrowed:
            return {"ok": False, "message": "借出的图书须先归还。", "book_id": book_id}
        books.remove(book)
        return {"ok": True, "message": "已删除《{}》。".format(book.title)}
    return {"ok": False, "message": "未知操作。"}


def load_books(filename):
    try:
        source = open(filename, encoding="utf-8-sig", newline="")
    except FileNotFoundError:
        return []

    records = []
    with source:
        rows = csv.DictReader(source)
        if tuple(rows.fieldnames or ()) != CSV_FIELDS:
            raise ValueError("CSV 表头应为 {}。".format(",".join(CSV_FIELDS)))
        for row in rows:
            if row["is_borrowed"] not in ("0", "1"):
                raise ValueError("第 {} 行的借阅状态应为 0 或 1。".format(rows.line_num))
            row["is_borrowed"] = row["is_borrowed"] == "1"
            records.append(row)
    return books_from_records(records)


def save_books(filename, books):
    folder = os.path.dirname(os.path.abspath(filename))
    temporary_name = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="", dir=folder, delete=False
        ) as destination:
            temporary_name = destination.name
            writer = csv.DictWriter(destination, fieldnames=CSV_FIELDS)
            writer.writeheader()
            for record in book_records(books):
                record["is_borrowed"] = int(record["is_borrowed"])
                writer.writerow(record)
        os.replace(temporary_name, filename)
    finally:
        if temporary_name is not None and os.path.exists(temporary_name):
            os.remove(temporary_name)


def main():
    try:
        books = load_books(DATA_FILE)
    except (OSError, ValueError, csv.Error) as error:
        print("读取图书数据失败：{}".format(error))
        return 1

    actions = {
        "1": "add", "2": "list", "3": "query", "4": "borrow",
        "5": "return", "6": "delete", "7": "stats",
    }
    while True:
        print("\n图书信息管理")
        print("1 新增  2 显示  3 查询  4 借出  5 归还")
        print("6 删除  7 统计  8 保存  0 退出")
        try:
            choice = input("请选择操作：").strip()
            if choice == "0":
                return 0
            if choice == "8":
                try:
                    save_books(DATA_FILE, books)
                    print("已保存至 {}".format(DATA_FILE))
                except (OSError, csv.Error) as error:
                    print("保存失败：{}".format(error))
                continue

            action = actions.get(choice)
            if action is None:
                print("请输入菜单中的选项。")
                continue
            book_id = title = author = ""
            if action not in ("list", "stats"):
                book_id = input("图书编号：")
            if action == "add":
                title = input("书名：")
                author = input("作者：")

            result = apply_action(books, action, book_id, title, author)
            print(result["message"])
            if action == "list":
                for book in books:
                    print(book.show_info())
        except (EOFError, KeyboardInterrupt):
            print("\n已退出图书管理。")
            return 0


if __name__ == "__main__":
    raise SystemExit(main())
